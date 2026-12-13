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
      public readonly events = { off: () => {}, once: () => {} };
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
import type { BossStageDirector } from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  buildEnemyIntents,
  computePactFactors,
} from '../src/sim/battle/combat';
import {
  applyPlayerOnHitRelicAndAffixHooks,
  resolveAttackerRelicModifiers,
} from '../src/sim/battle/relics';
import {
  STATUS_CORRODE,
  STATUS_WEAKNESS,
  setStatusStacks,
} from '../src/sim/battle/statuses';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SimEvent,
  type SkillDef,
} from '../src/sim/index';
import type { BattleView, BossStageHudView, UiViewModel } from '../src/ui/viewModel';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function assertSaveRoundTripOk(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const mem = new MemoryStorage();
  const opts = content !== undefined ? { content } : undefined;
  const saved = saveRunState(state, mem, undefined, opts);
  expect(saved.ok, `${label}: saveRunState must succeed`).toBe(true);
  const loaded = loadRunSave(mem, opts);
  expect(loaded.status, `${label}: loadRunSave must return ok`).toBe('ok');
}

function assertTamperedSaveRejected(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const mem = new MemoryStorage();
  const opts = content !== undefined ? { content } : undefined;
  mem.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
  expect(loadRunSave(mem, opts).status, `${label}: tampered save must be corrupted`).toBe(
    'corrupted',
  );
  expect(
    saveRunState(state, new MemoryStorage(), undefined, opts).ok,
    `${label}: saveRunState must reject`,
  ).toBe(false);
}

function withConsistentBattleMeta(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  if (state.battle === null) return state;
  const enemies = state.battle.enemies;
  const pactTarget = enemies.find((e) => e.hp > 0) ?? enemies[0];
  return {
    ...state,
    battle: {
      ...state.battle,
      enemyIntents: buildEnemyIntents(
        enemies,
        state.party.members[state.party.activeIndex],
        state.battle.turn,
        content,
        state.battle.skillCooldowns,
        state.party.members.filter((m) => m.hp > 0).length,
        state.party.members,
        10000,
        state.battle.bossState,
      ),
      ...(pactTarget !== undefined
        ? {
            pactTargetUid: pactTarget.uid,
            pactFactors: computePactFactors(
              pactTarget,
              state.party,
              state.floorHostility,
              state.battle.isBoss,
              state.battle.enemyShieldBroken,
              enemies.filter((e) => e.hp > 0).length,
              content,
              state.battle.enemyAdvantageHits,
              0,
              state.battle.brokenEnemyUids,
              state.battle.enemyAdvantageHitsByUid,
              state.battle.bossState !== undefined &&
                state.battle.bossState.bossUid === pactTarget.uid &&
                state.battle.bossState.phase < state.battle.bossState.maxPhases,
            ),
          }
        : {}),
    },
  };
}

function buildGenuineCappedF3FumeWithRelic(
  party: readonly string[],
  content: ContentPack,
): { readonly state: RunState; readonly relicId: string } {
  let claimedState: RunState | null = null;
  let claimedRelicId = '';
  for (let s = 1; s <= 500; s += 1) {
    const init = createRun(s, {
      starterParty: party.map((speciesId) => ({ speciesId })),
      content,
      maxFloors: 5,
    });
    const f1Shrine = init.dungeon.shrines[0];
    if (f1Shrine === undefined) continue;
    const claimed = step(
      { ...init, dungeon: { ...init.dungeon, playerPos: f1Shrine.pos } },
      { type: 'interact' },
      content,
    );
    const activeRelic = claimed.relics.find((r) => r.active);
    if (activeRelic !== undefined) {
      claimedState = claimed;
      claimedRelicId = activeRelic.id;
      break;
    }
  }
  expect(claimedState, 'must find seed with active shrine relic').not.toBeNull();
  let cur = claimedState!;
  for (let f = 1; f < 3; f += 1) {
    cur = step(
      {
        ...cur,
        dungeon: {
          ...cur.dungeon,
          playerPos: cur.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters: cur.dungeon.encounters.map((e) =>
            e.tier === 'boss' ? { ...e, resolved: true } : e,
          ),
        },
      },
      { type: 'interact' },
      content,
    );
  }
  const rawBoss = cur.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
  const bossNode: EncounterNode = { ...rawBoss, speciesId: 'corrode_fume' };
  let entered: RunState | null = null;
  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (
      px < 0 ||
      py < 0 ||
      px >= cur.dungeon.width ||
      py >= cur.dungeon.height ||
      cur.dungeon.tiles[py * cur.dungeon.width + px] === 'wall'
    ) {
      continue;
    }
    const next = step(
      {
        ...cur,
        dungeon: {
          ...cur.dungeon,
          playerPos: { x: px, y: py },
          encounters: cur.dungeon.encounters.map((e) =>
            e.id === bossNode.id ? bossNode : { ...e, resolved: true },
          ),
          shrines: cur.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
        },
      },
      { type: 'move', dir: d.dir },
      content,
    );
    if (next.phase === 'battle' && next.battle !== null) {
      entered = next;
      break;
    }
  }
  expect(entered).not.toBeNull();
  cur = {
    ...entered!,
    party: {
      ...entered!.party,
      members: entered!.party.members.map((m) => ({ ...m, hp: 300, maxHp: 300 })),
    },
  };
  for (let turn = 1; turn <= 30 && cur.phase === 'battle' && cur.battle !== null; turn += 1) {
    const boss = cur.battle.enemies[0]!;
    const chargeNow = cur.battle.bossState?.charge ?? null;
    if (
      boss.weakness >= 5 &&
      chargeNow !== null &&
      chargeNow.remainingTurns >= 2 &&
      cur.party.activeIndex === 0 &&
      cur.battle.turn >= 3
    ) {
      return { state: cur, relicId: claimedRelicId };
    }
    if (boss.weakness < 5) {
      const dewMemberIdx = cur.party.members.findIndex((m) => {
        if (m.hp <= 0 || !m.skillIds.includes('uni_moss_dew')) return false;
        return (cur.battle!.skillCooldowns[`${m.uid}:uni_moss_dew`] ?? 0) === 0;
      });
      if (dewMemberIdx >= 0 && cur.party.activeIndex === dewMemberIdx) {
        const skIdx = cur.party.members[dewMemberIdx]!.skillIds.indexOf('uni_moss_dew');
        cur = step(cur, { type: 'use_skill', skillIndex: skIdx, targetIndex: 0 }, content);
        continue;
      }
      if (dewMemberIdx >= 0 && cur.party.activeIndex !== dewMemberIdx) {
        cur = step(cur, { type: 'switch_active', memberIndex: dewMemberIdx }, content);
        continue;
      }
    }
    const turnsSinceCharge = cur.battle.bossState?.turnsSinceCharge ?? 0;
    if (chargeNow === null && turnsSinceCharge >= 2 && cur.party.activeIndex !== 0) {
      cur = step(cur, { type: 'switch_active', memberIndex: 0 }, content);
      continue;
    }
    const nextSwitch = cur.party.members.findIndex(
      (m, idx) => idx !== cur.party.activeIndex && m.hp > 0 && idx !== 0,
    );
    const anySwitch = cur.party.members.findIndex(
      (m, idx) => idx !== cur.party.activeIndex && m.hp > 0,
    );
    cur = step(
      cur,
      { type: 'switch_active', memberIndex: nextSwitch >= 0 ? nextSwitch : anySwitch },
      content,
    );
  }
  throw new Error('Failed to reach genuine capped weakness===5 charging state on f3_fume');
}

function makeUnit(overrides: Partial<CreatureInstance> & { readonly uid: string }): CreatureInstance {
  return {
    speciesId: 'seal_stele',
    element: 'earth',
    clan: 'seal',
    row: 'front',
    level: 3,
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 15,
    def: 5,
    spd: 12,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    skillIds: ['seal_etch'],
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function createRecordingCanvasCtx(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
} {
  const texts: string[] = [];
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const raw = {
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    moveTo: noop,
    lineTo: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: noop,
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: (text: string) => {
      texts.push(text);
    },
  };
  return { ctx: raw as unknown as CanvasRenderingContext2D, texts };
}

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public value = '';
  public htmlFor = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeDomElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === 'id') this.id = v;
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public blur(): void {}
  public querySelector(): FakeDomElement | null {
    return null;
  }
  public querySelectorAll(): FakeDomElement[] {
    return [];
  }
  public getContext(): null {
    return null;
  }
  public getBoundingClientRect() {
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const installedKeys = ['document', 'window', 'localStorage', 'HTMLElement', 'Element'] as const;

function installHeadlessGlobals(): FakeDomElement {
  if (savedGlobals.size === 0) {
    for (const key of installedKeys) {
      savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const host = new FakeDomElement('div');
  const storageMap = new Map<string, string>();
  const storage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
  };
  const doc = {
    body: host,
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    location: { search: '' },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeDomElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeDomElement, configurable: true, writable: true });
  return host;
}

afterEach(() => {
  for (const [key, desc] of savedGlobals.entries()) {
    if (desc === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, desc);
    }
  }
  savedGlobals.clear();
  vi.restoreAllMocks();
});

function makeF5BossHudView(): BossStageHudView {
  return {
    archetypeId: 'f5_abyss_fume',
    bossName: '瘴蚀兽',
    bossTitle: '双瘴渊主 · 瘴蚀兽',
    clan: 'corrode',
    element: 'wood',
    hp: 26,
    maxHp: 59,
    shield: 68,
    phase: 3,
    maxPhases: 3,
    phaseTitle: '终夜归瘴',
    phaseThresholdsBp: [7000, 4500],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 35,
    statuses: [],
    isSelectedTarget: true,
    charge: null,
    intentSummary: null,
  };
}

describe('R15-B Commit 11: FINDING-5 Storage Counter-KO Ground Truth, [R95-3] Cap-5 onceKey Decoupling & FINDING-6 Double-Phase Audio/Summon Alignment', () => {
  describe('1. R15 FINDING-5: combat.ts onImmediateBreakOrHit counter-KO ground truth & storage.ts anti-tamper lockstep', () => {
    it('proves live step() skips applyPlayerOnHitRelicAndAffixHooks on enemy on_hit counter-KO (so storage.ts MUST keep rejecting forged post-counter-KO interrupts) while accepting post-interrupt slower-enemy KO', () => {
      const lethalCounterSkill: SkillDef = {
        id: 'test_r15_enemy_lethal_counter',
        name: '致命反噬',
        description: '受击时反击致命伤害。',
        element: 'wood',
        trigger: 'on_hit',
        target: 'enemy_active',
        effect: 'damage',
        power: 500,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 500, pierceShield: true }],
      };
      const baseWithCounterSkill: ContentPack = {
        ...CONTENT_PACK,
        skills: [...CONTENT_PACK.skills, lethalCounterSkill],
      };

      const { state: capBase, relicId } = buildGenuineCappedF3FumeWithRelic(
        ['seal_stele', 'corrode_moss', 'corrode_bronze'],
        baseWithCounterSkill,
      );

      // Give the claimed active relic an unscoped on_hit apply_weakness hook (no break-weakness synergy).
      // Also attach test_r15_enemy_lethal_counter to corrode_fume species so storage species/skill lookup stays coherent.
      const counterContent: ContentPack = {
        ...baseWithCounterSkill,
        relics: baseWithCounterSkill.relics.map((r) =>
          r.id === relicId
            ? {
                ...r,
                synergyTags: ['corrode'],
                effects: [
                  {
                    hook: 'on_hit' as const,
                    op: { op: 'apply_weakness' as const, target: 'enemy' as const, stacks: 1 },
                  },
                ],
              }
            : r,
        ),
        species: baseWithCounterSkill.species.map((sp) =>
          sp.id === 'corrode_fume'
            ? { ...sp, skillIds: [...sp.skillIds, lethalCounterSkill.id] }
            : sp,
        ),
      };

      const bossUid = capBase.battle!.bossState!.bossUid;
      const actorUid = capBase.party.members[0]!.uid;
      const etchIdx = capBase.party.members[0]!.skillIds.indexOf('seal_etch');
      expect(etchIdx).toBeGreaterThanOrEqual(0);

      // (A) Live step() with enemy on_hit lethal counter:
      // combat.ts:2332 passes onImmediateBreakOrHit into executeStructuredSkillEffects (effects.ts:642),
      // so the enemy counter KOs active unit A BEFORE combat.ts:2407 (!res.activeFainted) ->
      // applyPlayerOnHitRelicAndAffixHooks does NOT execute and boss_charge_interrupted is NOT emitted!
      const stagedCounterKo = withConsistentBattleMeta(
        {
          ...capBase,
          party: {
            ...capBase.party,
            members: capBase.party.members.map((m, idx) =>
              idx === 0 ? { ...m, hp: 5, shield: 0, spd: 50 } : m,
            ),
          },
          battle: {
            ...capBase.battle!,
            enemies: capBase.battle!.enemies.map((e, idx) =>
              idx === 0
                ? {
                    ...e,
                    shield: 0,
                    hp: e.maxHp,
                    skillIds: [...e.skillIds, lethalCounterSkill.id],
                  }
                : { ...e, hp: e.maxHp },
            ),
          },
        },
        counterContent,
      );

      const liveCounterKo = step(
        stagedCounterKo,
        { type: 'use_skill', skillIndex: etchIdx, targetIndex: 0 },
        counterContent,
      );
      expect(
        liveCounterKo.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.actorUid === actorUid && ev.targetUid === bossUid,
        ),
        'active unit A must have attacked boss with structured skill seal_etch',
      ).toBe(true);
      expect(
        liveCounterKo.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.actorUid === bossUid && ev.targetUid === actorUid,
        ),
        'boss on_hit lethal counter must have fired against A',
      ).toBe(true);
      expect(
        liveCounterKo.lastEvents.some(
          (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === actorUid,
        ),
        'active unit A must have fainted from boss on_hit counter',
      ).toBe(true);
      expect(
        liveCounterKo.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted'),
        'live step() must NOT emit boss_charge_interrupted when onImmediateBreakOrHit counter KOs A before combat.ts:2407',
      ).toBe(false);
      expect(liveCounterKo.battle?.bossState?.charge).not.toBeNull();
      assertSaveRoundTripOk(
        liveCounterKo,
        'legitimate live counter-KO save (boss still charging) must pass save/load',
        counterContent,
      );

      // (B) Negative control 1 (FINDING-5 anti-tamper lockstep):
      // Forging boss_charge_interrupted(reason: 'min_weakness') onto the live counter-KO timeline MUST be rejected as corrupted!
      const bossAfterCounter = liveCounterKo.battle!.enemies[0]!;
      const expectedBacklash = Math.max(1, Math.floor((bossAfterCounter.maxHp * 1200) / 10000));
      const forgedCounterKoInterrupt = withConsistentBattleMeta(
        {
          ...liveCounterKo,
          stats: {
            ...liveCounterKo.stats,
            damageDealt: liveCounterKo.stats.damageDealt + expectedBacklash,
          },
          battle: {
            ...liveCounterKo.battle!,
            enemies: liveCounterKo.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, hp: Math.max(1, e.hp - expectedBacklash) } : e,
            ),
            bossState: { ...liveCounterKo.battle!.bossState!, charge: null, turnsSinceCharge: 0 },
          },
          lastEvents: [
            ...liveCounterKo.lastEvents,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: expectedBacklash,
              weaknessApplied: 0,
              vulnerableApplied: 2,
              phase: liveCounterKo.battle!.bossState!.phase,
            } satisfies SimEvent,
          ],
        },
        counterContent,
      );
      assertTamperedSaveRejected(
        forgedCounterKoInterrupt,
        'forged min_weakness interrupt after counter-KO (where combat.ts:2407 skipped on-hit hooks) must remain corrupted',
        counterContent,
      );

      // (C) Negative control 2: pre-attack faint & no-enemy-counter self-KO before interrupt MUST remain corrupted
      const forgedPreAttackFaint = withConsistentBattleMeta(
        {
          ...forgedCounterKoInterrupt,
          lastEvents: [
            { type: 'unit_fainted', side: 'player', uid: actorUid } satisfies SimEvent,
            {
              type: 'attack_resolved',
              actorUid,
              targetUid: bossUid,
              skillId: 'seal_etch',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            } satisfies SimEvent,
            { type: 'active_switched', fromIndex: 0, toIndex: 1 } satisfies SimEvent,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: expectedBacklash,
              weaknessApplied: 0,
              vulnerableApplied: 2,
              phase: liveCounterKo.battle!.bossState!.phase,
            } satisfies SimEvent,
          ],
        },
        counterContent,
      );
      assertTamperedSaveRejected(
        forgedPreAttackFaint,
        'forged min_weakness with pre-attack faint must be corrupted',
        counterContent,
      );

      const forgedNoCounterSelfKo = withConsistentBattleMeta(
        {
          ...forgedCounterKoInterrupt,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid,
              targetUid: bossUid,
              skillId: 'seal_etch',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            } satisfies SimEvent,
            { type: 'unit_fainted', side: 'player', uid: actorUid } satisfies SimEvent,
            { type: 'active_switched', fromIndex: 0, toIndex: 1 } satisfies SimEvent,
            {
              type: 'boss_charge_interrupted',
              bossUid,
              ultimateId: 'fume_blight',
              reason: 'min_weakness',
              selfDamage: expectedBacklash,
              weaknessApplied: 0,
              vulnerableApplied: 2,
              phase: liveCounterKo.battle!.bossState!.phase,
            } satisfies SimEvent,
          ],
        },
        counterContent,
      );
      assertTamperedSaveRejected(
        forgedNoCounterSelfKo,
        'forged min_weakness with no-enemy-counter self-KO must be corrupted',
        counterContent,
      );

      // (D) Live step() positive control: A survives its structured skill hit -> combat.ts:2408 triggers
      // unscoped on_hit weakness relic at cap 5 -> combat.ts:2454 emits boss_charge_interrupted ->
      // THEN slower enemy KOs A (unit_fainted AFTER interrupt) -> save/load MUST return 'ok'!
      const noCounterRelicContent: ContentPack = {
        ...CONTENT_PACK,
        relics: CONTENT_PACK.relics.map((r) =>
          r.id === relicId
            ? {
                ...r,
                synergyTags: ['corrode'],
                effects: [
                  {
                    hook: 'on_hit' as const,
                    op: { op: 'apply_weakness' as const, target: 'enemy' as const, stacks: 1 },
                  },
                ],
              }
            : r,
        ),
      };
      const stagedPostInterruptKo = withConsistentBattleMeta(
        {
          ...capBase,
          party: {
            ...capBase.party,
            members: capBase.party.members.map((m, idx) =>
              idx === 0 ? { ...m, hp: 1, shield: 0, spd: 50 } : m,
            ),
          },
          battle: {
            ...capBase.battle!,
            enemies: capBase.battle!.enemies.map((e, idx) =>
              idx === 0 ? { ...e, shield: 50, hp: e.maxHp, spd: 5 } : { ...e, hp: e.maxHp, spd: 8 },
            ),
          },
        },
        noCounterRelicContent,
      );
      const livePostInterruptKo = step(
        stagedPostInterruptKo,
        { type: 'use_skill', skillIndex: etchIdx, targetIndex: 0 },
        noCounterRelicContent,
      );
      const intIdx = livePostInterruptKo.lastEvents.findIndex(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
      );
      const faintIdx = livePostInterruptKo.lastEvents.findIndex(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === actorUid,
      );
      expect(intIdx, 'surviving actor must interrupt boss at cap 5 via unscoped on_hit weakness relic').toBeGreaterThanOrEqual(0);
      expect(faintIdx, 'slower enemy must KO actor A AFTER boss_charge_interrupted').toBeGreaterThan(intIdx);
      assertSaveRoundTripOk(
        livePostInterruptKo,
        'live cap-5 unscoped on_hit weakness interrupt followed by slower-enemy KO of A must load ok',
        noCounterRelicContent,
      );
    });
  });

  describe('2. [@mon-core R95-3][P2]: applyPlayerOnHitRelicAndAffixHooks cap-5 onceKey decoupling', () => {
    it('consumes oncePerBattle weakness onceKey at cap 5 identically with and without weaknessAttemptedUids passed', () => {
      const onceRelicId = 'relic_test_r95_once_weak';
      const customContent: ContentPack = {
        ...CONTENT_PACK,
        relics: [
          ...CONTENT_PACK.relics,
          {
            id: onceRelicId,
            name: '试蚀一次性遗物',
            description: '每场战斗首次命中施加1层虚弱。',
            category: 'combat',
            rarity: 'common',
            synergyTags: ['corrode'],
            upsideSummary: '首次命中施加虚弱',
            downsideSummary: '无',
            effects: [
              {
                hook: 'on_hit',
                oncePerBattle: true,
                op: { op: 'apply_weakness', target: 'enemy', stacks: 1 },
              },
            ],
          },
          {
            id: 'relic_test_r95_once_corrode',
            name: '试腐一次性遗物',
            description: '每场战斗首次命中施加1层腐蚀。',
            category: 'combat',
            rarity: 'common',
            synergyTags: ['corrode'],
            upsideSummary: '首次命中施加腐蚀',
            downsideSummary: '无',
            effects: [
              {
                hook: 'on_hit',
                oncePerBattle: true,
                op: { op: 'apply_status', target: 'enemy', statusId: STATUS_CORRODE, stacks: 1, duration: 2 },
              },
            ],
          },
        ],
      };

      const attacker = makeUnit({ uid: 'ally_r95' });
      const cappedEnemy = setStatusStacks(
        setStatusStacks(makeUnit({ uid: 'boss_r95', speciesId: 'corrode_fume' }), STATUS_WEAKNESS, 5),
        STATUS_CORRODE,
        99,
      );
      const relics = [{ id: onceRelicId, active: true, charges: 1, maxCharges: 1, triggeredCount: 0 }];
      const expectedKey = `relic:${onceRelicId}:0`;

      // Run WITH weaknessAttemptedUids supplied
      const triggeredWithTracker = new Set<string>();
      const weaknessTracker = new Set<string>();
      const eventsWithTracker: SimEvent[] = [];
      const modWithTracker = resolveAttackerRelicModifiers(
        relics,
        attacker,
        attacker.element,
        customContent,
        triggeredWithTracker,
      );
      applyPlayerOnHitRelicAndAffixHooks({
        partyMembers: [attacker],
        activeIndex: 0,
        enemies: [cappedEnemy],
        hitTargetUids: [cappedEnemy.uid],
        attackerMod: modWithTracker,
        events: eventsWithTracker,
        triggeredOnceKeys: triggeredWithTracker,
        weaknessAttemptedUids: weaknessTracker,
      });

      // Run WITHOUT weaknessAttemptedUids supplied
      const triggeredWithoutTracker = new Set<string>();
      const eventsWithoutTracker: SimEvent[] = [];
      const modWithoutTracker = resolveAttackerRelicModifiers(
        relics,
        attacker,
        attacker.element,
        customContent,
        triggeredWithoutTracker,
      );
      applyPlayerOnHitRelicAndAffixHooks({
        partyMembers: [attacker],
        activeIndex: 0,
        enemies: [cappedEnemy],
        hitTargetUids: [cappedEnemy.uid],
        attackerMod: modWithoutTracker,
        events: eventsWithoutTracker,
        triggeredOnceKeys: triggeredWithoutTracker,
      });

      expect(weaknessTracker.has(cappedEnemy.uid)).toBe(true);
      expect(triggeredWithTracker.has(expectedKey)).toBe(true);
      expect(
        triggeredWithoutTracker.has(expectedKey),
        'cap-5 onceKey consumption must NOT depend on whether optional weaknessAttemptedUids was passed',
      ).toBe(true);
      expect([...triggeredWithoutTracker]).toEqual([...triggeredWithTracker]);
      expect(eventsWithoutTracker).toEqual(eventsWithTracker);

      // Non-weakness capped status (corrode at cap 99, addedStacks === 0) must still preserve existing non-consumption
      const corrodeRelics = [
        { id: 'relic_test_r95_once_corrode', active: true, charges: 1, maxCharges: 1, triggeredCount: 0 },
      ];
      const triggeredCorrode = new Set<string>();
      const modCorrode = resolveAttackerRelicModifiers(
        corrodeRelics,
        attacker,
        attacker.element,
        customContent,
        triggeredCorrode,
      );
      applyPlayerOnHitRelicAndAffixHooks({
        partyMembers: [attacker],
        activeIndex: 0,
        enemies: [cappedEnemy],
        hitTargetUids: [cappedEnemy.uid],
        attackerMod: modCorrode,
        events: [],
        triggeredOnceKeys: triggeredCorrode,
      });
      expect(triggeredCorrode.has('relic:relic_test_r95_once_corrode:0')).toBe(false);
    });
  });

  describe('3. R15 FINDING-6 [P2]: double-phase P1->P2->P3 collapsed element-shift audio alignment', () => {
    it('fires playBossElementShiftSfx ONCE for the final element at coalesced shiftVisualDelayMs (including calm toggle & Beat-0) while preserving sequential boss_summoned stagger contract', () => {
      const host = installHeadlessGlobals();
      const scene = new ExploreScene({
        uiContainer: host as unknown as HTMLElement,
      }) as unknown as {
        create(): void;
        dispose(): void;
        update(t: number, dt: number): void;
        currentVm: UiViewModel;
        storedMotionChoice: 'full' | 'reduced';
        syncMotionStimulusMode(): void;
        bossStageDirector: BossStageDirector;
        pendingDelayedBossAudio: Array<{ remainingSec: number }>;
        audio: {
          playCue: (cue: string, opts?: Record<string, unknown>) => boolean;
          playBossElementShiftSfx: (opts?: Record<string, unknown>) => boolean;
        };
        triggerFeedbackForStep(
          state: RunState,
          vm: UiViewModel,
          prevBattleView: BattleView | null,
          isDeferredBattleStartFlush?: boolean,
        ): void;
      };
      scene.create();
      try {
        const cueSpy = vi.spyOn(scene.audio, 'playCue');
        const shiftSfxSpy = vi.spyOn(scene.audio, 'playBossElementShiftSfx');
        const summonDirSpy = vi.spyOn(scene.bossStageDirector, 'triggerSummonArrival');

        const base = createRun(88, {
          starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'echo_chime' }],
          content: CONTENT_PACK,
          maxFloors: 5,
        });
        const m0 = base.party.members[0]!;
        const bossUid = 'boss_f5_finding6';
        const battleView: BattleView = {
          turn: 3,
          isBoss: true,
          allies: [
            {
              instanceId: m0.uid,
              speciesId: m0.speciesId,
              name: '井鸣兽',
              clan: m0.clan,
              element: m0.element,
              side: 'ally',
              row: 'front',
              isActive: true,
              isBoss: false,
              hp: m0.hp,
              maxHp: m0.maxHp,
              shield: 0,
              spd: m0.spd,
              charge: 1,
              maxCharge: 4,
              weakness: 0,
              hostility: 0,
              affixes: [],
              statuses: [],
            },
          ],
          foes: [
            {
              instanceId: bossUid,
              speciesId: 'corrode_fume',
              name: '瘴蚀兽',
              clan: 'corrode',
              element: 'wood',
              side: 'foe',
              row: 'front',
              isActive: true,
              isBoss: true,
              hp: 26,
              maxHp: 59,
              shield: 68,
              spd: 14,
              charge: 1,
              maxCharge: 4,
              weakness: 0,
              hostility: 35,
              affixes: [],
              statuses: [],
            },
          ],
          binding: null,
          canFlee: false,
          enemyIntents: [],
          // 2 hits so Beat-1 hit on boss gives resolveBossCeremonyDelayMs(bossUid) = 200ms > 0
          recentEvents: [
            {
              id: 'sim_10_0',
              kind: 'hit',
              sourceId: bossUid,
              targetId: m0.uid,
              value: 10,
              effectiveness: 'neutral',
              label: '10',
            },
            {
              id: 'sim_10_1',
              kind: 'hit',
              sourceId: m0.uid,
              targetId: bossUid,
              value: 45,
              effectiveness: 'advantage',
              label: '45',
            },
          ],
          bossStage: makeF5BossHudView(),
        };

        const doublePhaseWithP3SummonState: RunState = {
          ...base,
          tick: 10,
          floor: 5,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: bossUid,
              targetUid: m0.uid,
              skillId: 'corrode_spores',
              damage: 10,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: m0.uid,
              targetUid: bossUid,
              skillId: 'echo_ripple',
              damage: 45,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: 'f5_abyss_fume',
              fromPhase: 1,
              toPhase: 2,
              shieldGained: 40,
              spdDelta: 2,
            },
            {
              type: 'boss_element_shifted',
              bossUid,
              fromElement: 'fire',
              toElement: 'water',
              phase: 2,
            },
            {
              type: 'boss_phase_changed',
              bossUid,
              archetypeId: 'f5_abyss_fume',
              fromPhase: 2,
              toPhase: 3,
              shieldGained: 24,
              spdDelta: 2,
            },
            {
              type: 'boss_element_shifted',
              bossUid,
              fromElement: 'water',
              toElement: 'wood',
              phase: 3,
            },
            {
              type: 'boss_summoned',
              bossUid,
              summonedUid: 'add_p3_moss',
              speciesId: 'corrode_moss',
              row: 'back',
              scaleBp: 5400,
            },
          ],
        };

        const vm: UiViewModel = { ...scene.currentVm, phase: 'battle', battle: battleView };
        scene.currentVm = vm;
        scene.triggerFeedbackForStep(doublePhaseWithP3SummonState, vm, battleView, false);

        // 1. boss-gong fires ONCE at 0.2s
        const gongCalls = cueSpy.mock.calls.filter(([cue]) => cue === 'boss-gong');
        expect(gongCalls).toHaveLength(1);
        expect(gongCalls[0]?.[1]).toEqual({ delaySec: 0.2 });

        // 2. playBossElementShiftSfx fires ONCE for final element ('wood') at 0.2s (NO +260ms 0.46s drag, NO duplicate 'water' cue!)
        expect(shiftSfxSpy).toHaveBeenCalledTimes(1);
        expect(shiftSfxSpy).toHaveBeenCalledWith({ toElement: 'wood', delaySec: 0.2 });
        expect(scene.pendingDelayedBossAudio).toHaveLength(0);

        // 3. P3 boss_summoned unit-swap SFX preserves @mon-fx sequential-phase stagger (200 + 260 = 460ms -> 0.46s)
        const swapCalls = cueSpy.mock.calls.filter(([cue]) => cue === 'unit-swap');
        expect(swapCalls).toHaveLength(1);
        expect(swapCalls[0]?.[1]).toMatchObject({ delaySec: 0.46 });

        // 4. Advance 250ms (past 200ms coalesced beat): coalesced phase + element-shift overlays MUST have fired;
        // advance another 250ms (past 460ms staggered summon beat): P3 summon arrival visual MUST fire!
        expect(summonDirSpy).not.toHaveBeenCalled();
        for (let i = 1; i <= 5; i += 1) {
          scene.update(1000 + i * 50, 50);
        }
        const recMid = createRecordingCanvasCtx();
        scene.bossStageDirector.drawOverlay(recMid.ctx, VIEWPORT.width, VIEWPORT.height);
        const joinedMid = recMid.texts.join('\n');
        expect(joinedMid).toContain('连破二/三阶');
        expect(joinedMid).toContain('五行转相 · 火→水→木（改惧金）');

        for (let i = 6; i <= 10; i += 1) {
          scene.update(1000 + i * 50, 50);
        }
        expect(summonDirSpy).toHaveBeenCalledTimes(1);

        const rec = createRecordingCanvasCtx();
        scene.bossStageDirector.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        const joined = rec.texts.join('\n');
        expect(joined).toContain('增援入阵');

        // 5. Calm toggle (full -> reduced) before beat fires reschedules final shift ('wood') ONCE at 0.16s
        cueSpy.mockClear();
        shiftSfxSpy.mockClear();
        scene.triggerFeedbackForStep(doublePhaseWithP3SummonState, vm, battleView, false);
        cueSpy.mockClear();
        shiftSfxSpy.mockClear();
        scene.storedMotionChoice = 'reduced';
        scene.syncMotionStimulusMode();
        expect(shiftSfxSpy).toHaveBeenCalledTimes(1);
        expect(shiftSfxSpy).toHaveBeenCalledWith({ toElement: 'wood', delaySec: 0.16 });
        const calmSwapCalls = cueSpy.mock.calls.filter(([cue]) => cue === 'unit-swap');
        expect(calmSwapCalls).toHaveLength(1);
        expect(calmSwapCalls[0]?.[1]).toMatchObject({ delaySec: 0.16 });

        // 6. Beat-0 (delayMs === 0) double-phase skip + P3 summon fires synchronously without delaySec
        scene.storedMotionChoice = 'full';
        scene.syncMotionStimulusMode();
        cueSpy.mockClear();
        shiftSfxSpy.mockClear();
        summonDirSpy.mockClear();
        const beat0Battle: BattleView = { ...battleView, recentEvents: [] };
        const beat0Vm: UiViewModel = { ...scene.currentVm, phase: 'battle', battle: beat0Battle };
        scene.triggerFeedbackForStep(
          {
            ...doublePhaseWithP3SummonState,
            tick: 11,
            lastEvents: doublePhaseWithP3SummonState.lastEvents.filter(
              (e) => e.type !== 'attack_resolved',
            ),
          },
          beat0Vm,
          beat0Battle,
          false,
        );
        expect(shiftSfxSpy).toHaveBeenCalledTimes(1);
        expect(shiftSfxSpy).toHaveBeenCalledWith({ toElement: 'wood' });
        const beat0Swap = cueSpy.mock.calls.filter(([cue]) => cue === 'unit-swap');
        expect(beat0Swap).toHaveLength(1);
        expect(beat0Swap[0]?.[1]).toMatchObject({ delaySec: 0.26 });
        for (let i = 1; i <= 6; i += 1) {
          scene.update(2000 + i * 50, 50);
        }
        expect(summonDirSpy).toHaveBeenCalledTimes(1);
      } finally {
        scene.dispose();
      }
    });
  });
});
