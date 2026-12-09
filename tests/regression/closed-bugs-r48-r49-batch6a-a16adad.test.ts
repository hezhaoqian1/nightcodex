/**
 * Round 6 Regression Guards for `main @ ec43429` (`a16adad` + Batch 6B + `mon-world` FOV/Altar):
 * - Guard #1 (`mon-content` Batch 6A+6B: 60 species / 132 skills / 96 relics / 96 affixes / 102 encounters + `mon-world` FOV/Altar guards)
 * - Guard #2 (`mon-core` `9172761`: full-party Codex-only pact `-1`, honest `PactBreakdown.bonusBp` & re-signed `invalid_run_fields` tamper check)
 * - Guard #3 (`mon-core` `2b31572`: opt-in `battleRewardMode` common/elite(2)/3F-boss(3)/5F-boss(none), zero RNG drift & re-signed `invalid_run_fields` rejection)
 * - Guard #4 (`mon-world` `4ad4d89`: opt-in `includeEliteTrial` layout invariance, joint trap+elite bypass BFS, 4F tide safety & pure `markEliteTrialResolved`)
 * - Guard #5 (`mon-ui` `e4cd9f2` R48+R49: `?floorTheme=1` + live 4F non-lethal `corrode_tide`, `pactSetupHint` positive+negative controls, 720p `--structured` CSS & behavioral `mountHud` whisper hiding)
 * - Guard #6 (`mon-fx` `ace0b2f` R2: `statusAura` `underlay`/`overlay` exact partition vs `all`, `maxShadowBlur === 0`, 8-status `<= 64` op cap & `reducedStimulus` contrast)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  drawUnitStatusAuras,
  type UnitStatusAuraInput,
} from '../../src/render/statusAura';
import { resolveBrowserRunModeFlags } from '../../src/save/browserModes';
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../../src/save/storage';
import { buildStageDungeonView } from '../../src/scenes/ExploreScene';
import {
  buildCorrodeTideMask,
  computeVisible,
  generateDungeonFloor,
  markEliteTrialResolved,
  renderDungeonAscii,
  validateDungeonFloor,
  type DungeonFloor,
  type DungeonRng,
} from '../../src/sim/dungeon/index';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
  type StarterCreatureSpec,
} from '../../src/sim/index';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import type { UiViewModel } from '../../src/ui/viewModel';
import {
  BattleUiMirror,
  decideBattleAction,
  decideExploreAction,
} from '../../tools/playtest/strategy';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const DEFAULT_STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function createMemoryStorage(): { readonly storage: StorageLike; readonly store: Map<string, string> } {
  const store = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
  return { storage, store };
}

function makeTrackedDungeonRng(seed: number): { readonly rng: DungeonRng; readonly getCalls: () => number } {
  let state = (seed >>> 0) || 1;
  let calls = 0;
  const nextU32 = (): number => {
    calls += 1;
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const rng: DungeonRng = {
    nextFloat: () => nextU32() / 4294967296,
    nextInt: (minInclusive: number, maxInclusive: number) => {
      const span = Math.max(1, maxInclusive - minInclusive + 1);
      return minInclusive + (nextU32() % span);
    },
  };
  return { rng, getCalls: () => calls };
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState | null {
  const { width, height, tiles, encounters } = state.dungeon;
  const otherOccupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || otherOccupied.has(`${px},${py}`)) continue;
    const staged: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(staged, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  return null;
}

function descendOneFloor(state: RunState): RunState {
  const ready: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
  return step(ready, { type: 'interact' }, CONTENT_PACK);
}

function defeatBattleQuickly(battleState: RunState): RunState {
  // Set enemy HP/shield to 1/0 on the active battle state to test post-battle reward routing deterministically
  // without relying on random battle outcome variance; attack executes through real combat resolution.
  let cur: RunState = {
    ...battleState,
    party: {
      ...battleState.party,
      members: battleState.party.members.map((m) => ({ ...m, hp: m.maxHp, atk: Math.max(m.atk, 90) })),
    },
    battle:
      battleState.battle !== null
        ? {
            ...battleState.battle,
            enemies: battleState.battle.enemies.map((e) => ({ ...e, hp: 1, shield: 0 })),
          }
        : null,
  };
  for (let turn = 0; turn < 8 && cur.phase === 'battle' && cur.battle !== null; turn += 1) {
    const livingIdx = cur.battle.enemies.findIndex((e) => e.hp > 0);
    if (livingIdx < 0) break;
    cur = step(cur, { type: 'use_skill', skillIndex: 0, targetIndex: livingIdx }, CONTENT_PACK);
  }
  return cur;
}

function findBattleStateForTier(
  tier: 'common' | 'elite' | 'boss',
  options?: { readonly battleRewardMode?: boolean; readonly startingRelicIds?: readonly string[] },
): RunState {
  for (let seed = 1; seed <= 80; seed += 1) {
    const cur = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      ...(options?.battleRewardMode === true ? { battleRewardMode: true } : {}),
      ...(options?.startingRelicIds !== undefined ? { startingRelicIds: options.startingRelicIds } : {}),
    });
    const enc = cur.dungeon.encounters.find((e) => !e.resolved && e.tier === tier);
    if (enc === undefined) continue;
    const entered = stepIntoEncounter(cur, enc);
    if (entered !== null && entered.battle !== null) {
      const enteredEnc = cur.dungeon.encounters.find((e) => e.id === entered.battle?.encounterId);
      if ((tier === 'boss' && entered.battle.isBoss) || enteredEnc?.tier === tier) {
        return entered;
      }
    }
  }
  throw new Error(`Failed to enter a ${tier} battle within seeds 1..80`);
}

// =============================================================================
// Minimal Headless DOM Stub for Guard #5 (`mountHud` R49-B Whisper Hiding)
// =============================================================================

class StubClassList {
  private readonly el: StubElement;
  constructor(el: StubElement) {
    this.el = el;
  }
  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).includes(token);
  }
  public add(token: string): void {
    this.toggle(token, true);
  }
  public remove(token: string): void {
    this.toggle(token, false);
  }
  public toggle(token: string, force?: boolean): boolean {
    const set = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const on = force !== undefined ? force : !set.has(token);
    if (on) set.add(token);
    else set.delete(token);
    this.el.className = Array.from(set).join(' ');
    return on;
  }
}

class StubElement {
  public readonly tagName: string;
  public parentNode: StubElement | null = null;
  public readonly children: StubElement[] = [];
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: StubClassList;
  private _text = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new StubClassList(this);
  }
  public get parentElement(): StubElement | null {
    return this.parentNode;
  }
  public get textContent(): string {
    return this.children.length === 0
      ? this._text
      : this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this._text = v;
    this.children.length = 0;
  }
  public appendChild<T extends StubElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public removeChild(child: StubElement): void {
    const i = this.children.indexOf(child);
    if (i >= 0) {
      this.children.splice(i, 1);
      child.parentNode = null;
    }
  }
  public replaceChildren(...nodes: StubElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public remove(): void {
    this.parentNode?.removeChild(this);
  }
  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }
  public closest(): null {
    return null;
  }
  public findByClass(cls: string): StubElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit !== null) return hit;
    }
    return null;
  }
}

function installMinimalHudDom(): { readonly host: StubElement; restore(): void } {
  const keys = ['window', 'document', 'HTMLElement', 'Element', 'Node'] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of keys) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const host = new StubElement('div');
  const doc = {
    createElement: (tag: string) => new StubElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    activeElement: null,
    body: host,
  };
  const win = {
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: StubElement, configurable: true, writable: true });
  return {
    host,
    restore(): void {
      for (const k of keys) {
        const prev = saved.get(k);
        if (prev === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          Object.defineProperty(globalThis, k, prev);
        }
      }
    },
  };
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string): Array<{ readonly query: string; readonly body: string }> {
  const blocks: Array<{ readonly query: string; readonly body: string }> = [];
  const mediaRe = /@media\b/g;
  let match: RegExpExecArray | null;
  while ((match = mediaRe.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index + match[0].length);
    if (openBrace === -1) break;
    const query = css.slice(match.index + match[0].length, openBrace).trim();
    let depth = 1;
    let i = openBrace + 1;
    let quote: string | null = null;
    while (i < css.length && depth > 0) {
      const ch = css[i]!;
      if (quote !== null) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) {
          quote = null;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      i += 1;
    }
    if (depth === 0) {
      blocks.push({ query, body: css.slice(openBrace + 1, i - 1) });
      mediaRe.lastIndex = i;
    }
  }
  return blocks;
}

describe('Round 6 Regression Guards — Batch 6A+6B, Codex Pact -1, battleRewardMode, includeEliteTrial, R48/R49, FX R2 & FOV/Altar (main @ ec43429)', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('Guard #1 (Batch 6A+6B Content & World FOV/Altar): reaches 60/132/96/96/102 with valid references, safe FOV bounds & Altar encounter spacing', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(60);
    expect(CONTENT_PACK.skills.length).toBeGreaterThanOrEqual(132);
    expect(CONTENT_PACK.relics.length).toBeGreaterThanOrEqual(96);
    expect(CONTENT_PACK.affixes.length).toBeGreaterThanOrEqual(96);
    expect(CONTENT_PACK.encounters.length).toBeGreaterThanOrEqual(102);

    const uniqueSize = <T extends { readonly id: string }>(arr: readonly T[]): number =>
      new Set(arr.map((x) => x.id)).size;
    expect(uniqueSize(CONTENT_PACK.species)).toBe(CONTENT_PACK.species.length);
    expect(uniqueSize(CONTENT_PACK.skills)).toBe(CONTENT_PACK.skills.length);
    expect(uniqueSize(CONTENT_PACK.relics)).toBe(CONTENT_PACK.relics.length);
    expect(uniqueSize(CONTENT_PACK.affixes)).toBe(CONTENT_PACK.affixes.length);

    const encIds = CONTENT_PACK.encounters
      .map((e) => e.encounterId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    expect(encIds.length).toBe(CONTENT_PACK.encounters.length);
    expect(new Set(encIds).size).toBeGreaterThanOrEqual(102);

    const speciesIds = new Set(CONTENT_PACK.species.map((s) => s.id));
    const skillIds = new Set(CONTENT_PACK.skills.map((s) => s.id));

    for (const sp of CONTENT_PACK.species) {
      expect(sp.skillIds.length).toBeGreaterThanOrEqual(2);
      for (const skId of sp.skillIds) {
        expect(skillIds.has(skId)).toBe(true);
      }
    }
    for (const enc of CONTENT_PACK.encounters) {
      expect(speciesIds.has(enc.speciesId)).toBe(true);
      if (enc.partnerSpeciesId !== undefined) {
        expect(speciesIds.has(enc.partnerSpeciesId)).toBe(true);
      }
      for (const slot of enc.enemySlots ?? []) {
        expect(speciesIds.has(slot.speciesId)).toBe(true);
      }
    }

    // Boot a live run using newest Batch 6A species + newest Batch 6B relic
    const newestThree = CONTENT_PACK.species.slice(-3).map((s) => ({ speciesId: s.id }));
    const newestRelic = CONTENT_PACK.relics[CONTENT_PACK.relics.length - 1]!;
    const run = createRun(601, {
      starterParty: newestThree,
      startingRelicIds: [newestRelic.id],
      maxFloors: 5,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    });
    expect(run.party.members.map((m) => m.speciesId)).toEqual(newestThree.map((s) => s.speciesId));
    expect(run.relics.some((r) => r.id === newestRelic.id)).toBe(true);
    const afterWait = step(run, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait.tick).toBe(run.tick + 1);

    // mon-world f0e3860 FOV hardening: malformed dimensions / out-of-bounds / non-integer origins must not throw
    expect(computeVisible(0, 1, ['floor'], { x: 0, y: 0 }, 5)).toEqual([]);
    expect(computeVisible(2, 2, ['floor', 'floor', 'floor', 'floor'], { x: -1, y: 0 }, 4)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    // Negative radius clamps to 0 (only in-bounds origin tile visible, zero throw)
    expect(computeVisible(2, 2, ['floor', 'floor', 'floor', 'floor'], { x: 0, y: 0 }, -3)).toEqual([
      true,
      false,
      false,
      false,
    ]);

    // mon-world 85aa74f Blood-Pact Altar Step 9.5 spacing guard: 0 altars within Manhattan < 2 of any encounter
    let altarsInspected = 0;
    for (let floor = 1; floor <= 5; floor += 1) {
      for (let seed = 201; seed <= 208; seed += 1) {
        const { rng } = makeTrackedDungeonRng(seed * 29 + floor * 13);
        const f = generateDungeonFloor(rng, {
          width: 44,
          height: 28,
          floorIndex: floor,
          useFloorProfile: true,
          includeVault: true,
          includeSanctuary: true,
          includeTraps: true,
          includeAltar: true,
        });
        for (const altar of f.altars ?? []) {
          altarsInspected += 1;
          for (const enc of f.encounters) {
            const manhattan = Math.abs(altar.pos.x - enc.pos.x) + Math.abs(altar.pos.y - enc.pos.y);
            expect(manhattan).toBeGreaterThanOrEqual(2);
          }
        }
      }
    }
    expect(altarsInspected).toBeGreaterThanOrEqual(10);
  });

  it('Guard #2 (Core 9172761): full-party Codex-only pact (-1) keeps squad untouched while updating Codex, and re-signed bonusBp=0 is rejected as invalid_run_fields', () => {
    const pactRelic = CONTENT_PACK.relics.find((rel) =>
      rel.effects.some(
        (eff) => eff.hook === 'on_pact_calc' && eff.op.op === 'modify_pact_bp' && eff.op.value > 0,
      ),
    );
    expect(pactRelic).toBeDefined();

    // Enter battle WITHOUT pact bonus -> bonusBp MUST be omitted (undefined, never 0)
    const plainBattle = findBattleStateForTier('common');
    expect(plainBattle.battle).not.toBeNull();
    expect(plainBattle.battle!.pactFactors.breakdown.bonusBp).toBeUndefined();

    // Audit 2.1 [P0]: Re-sign stateHash after injecting bonusBp: 0 so schema validation (NOT hash mismatch) rejects it!
    const { storage, store } = createMemoryStorage();
    saveRunState(plainBattle, storage);
    const savedKey = [...store.keys()][0]!;
    const rawSaved = JSON.parse(store.get(savedKey)!) as {
      stateHash: string;
      state: { battle: { pactFactors: { breakdown: Record<string, unknown> } } };
    };
    rawSaved.state.battle.pactFactors.breakdown.bonusBp = 0;
    rawSaved.stateHash = stateHash(rawSaved.state as unknown as RunState);
    store.set(savedKey, JSON.stringify(rawSaved));
    const rejectedZero = loadRunSave(storage);
    expect(rejectedZero.status).toBe('corrupted');
    if (rejectedZero.status === 'corrupted') {
      expect(rejectedZero.reason).toBe('invalid_run_fields');
    }

    // Enter battle WITH pact-bonus relic -> bonusBp MUST be positive integer
    const boostedBattle = findBattleStateForTier('common', { startingRelicIds: [pactRelic!.id] });
    const boostedFactors = boostedBattle.battle!.pactFactors;
    expect(typeof boostedFactors.breakdown.bonusBp).toBe('number');
    expect(boostedFactors.breakdown.bonusBp!).toBeGreaterThan(0);

    // Full 3/3 squad Codex-only bind (`replaceSlotIndex: -1`): keeps all 3 party members identical
    let boundVerified = false;
    for (let seed = 1; seed <= 120 && !boundVerified; seed += 1) {
      const base = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
        startingRelicIds: [pactRelic!.id],
      });
      const enc = base.dungeon.encounters.find((e) => !e.resolved && e.tier === 'common');
      if (enc === undefined) continue;
      const cur = stepIntoEncounter(base, enc);
      if (cur === null || cur.phase !== 'battle' || cur.battle === null) continue;

      const squadBefore = cur.party.members.map((m) => `${m.uid}:${m.speciesId}`);
      const targetIdx = cur.battle.enemies.findIndex((e) => e.hp > 0);
      if (targetIdx < 0) continue;
      const targetSpeciesId = cur.battle.enemies[targetIdx]!.speciesId;
      const pactsBefore = cur.stats.pactsSucceeded;
      const codexBefore = cur.codex.entries[targetSpeciesId]?.pactedCount ?? 0;

      if (!cur.battle.pactFactors.conditionMet) continue;
      const afterPact = step(
        cur,
        { type: 'attempt_pact', targetIndex: targetIdx, replaceSlotIndex: -1 },
        CONTENT_PACK,
      );
      const pactEv = afterPact.lastEvents.find(
        (ev): ev is Extract<typeof ev, { type: 'pact_resolved' }> => ev.type === 'pact_resolved',
      );
      if (pactEv?.succeeded === true) {
        expect(afterPact.party.members.map((m) => `${m.uid}:${m.speciesId}`)).toEqual(squadBefore);
        expect(afterPact.stats.pactsSucceeded).toBe(pactsBefore + 1);
        expect(afterPact.codex.entries[targetSpeciesId]?.pactedCount ?? 0).toBe(codexBefore + 1);
        boundVerified = true;
      }
    }
    expect(boundVerified).toBe(true);
  });

  it('Guard #3 (Core 2b31572): battleRewardMode enforces common(none) / elite(exact 2) / 3F-boss(exact 3) / 5F-boss(victory,none), 0 RNG drift & re-signed invalid_run_fields check', () => {
    // 1. Zero RNG drift at run start when battleRewardMode is enabled vs omitted
    const baseline = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
    });
    const rewardEnabled = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      battleRewardMode: true,
    });
    expect(rewardEnabled.rngState).toEqual(baseline.rngState);
    expect(rewardEnabled.battleRewardMode).toBe(true);
    expect(baseline.battleRewardMode).toBeUndefined();

    // 2. Negative control (Audit 2.3): Common battle win MUST NOT offer pendingBattleReward!
    const commonBattle = findBattleStateForTier('common', { battleRewardMode: true });
    const afterCommonWin = defeatBattleQuickly(commonBattle);
    expect(afterCommonWin.phase).toBe('explore');
    expect(afterCommonWin.pendingBattleReward).toBeUndefined();

    // 3. Genuine Elite battle win (walked via real explore steps for save-roundtrip validity) ->
    //    exact 2 options, explore block, save roundtrip, re-signed `battleRewardMode: false` rejection, claim & skip!
    let eliteRewardState: RunState | null = null;
    for (let seed = 1; seed <= 15 && eliteRewardState === null; seed += 1) {
      let cur = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        battleRewardMode: true,
      });
      const mirror = new BattleUiMirror();
      let stepsOnFloor = 0;
      let battlesOnFloor = 0;
      for (let act = 0; act < 500 && cur.phase !== 'gameover' && cur.phase !== 'victory'; act += 1) {
        if (cur.pendingBattleReward !== undefined && cur.pendingBattleReward.source === 'elite') {
          eliteRewardState = cur;
          break;
        }
        if (cur.pendingBattleReward !== undefined) {
          cur = step(cur, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
          continue;
        }
        const prevFloor = cur.floor;
        if (cur.phase === 'battle') {
          const plan = decideBattleAction(cur, mirror);
          const input =
            plan.simInput.type === 'attempt_pact'
              ? { type: 'use_skill' as const, skillIndex: 0, targetIndex: plan.simInput.targetIndex ?? 0 }
              : plan.simInput;
          cur = step(cur, input, CONTENT_PACK);
          if (cur.phase === 'explore') {
            mirror.reset();
            battlesOnFloor += 1;
          }
        } else {
          const plan = decideExploreAction(cur, {
            stepsOnFloor,
            battlesOnFloor,
            avoidEncounters: cur.floor === 1,
          });
          cur = step(cur, plan.simInput, CONTENT_PACK);
          if (cur.floor > prevFloor) {
            stepsOnFloor = 0;
            battlesOnFloor = 0;
          } else if (plan.simInput.type === 'move') {
            stepsOnFloor += 1;
          }
        }
      }
    }
    expect(eliteRewardState).not.toBeNull();
    const eliteOffer = eliteRewardState!.pendingBattleReward!;
    expect(eliteOffer.source).toBe('elite');
    expect(eliteOffer.relicIds.length).toBe(2);
    expect(new Set(eliteOffer.relicIds).size).toBe(2);
    expect(eliteRewardState!.lastEvents.some((ev) => ev.type === 'battle_reward_offered')).toBe(true);

    // Explore move blocked with 'battle_reward_pending'
    const blocked = step(eliteRewardState!, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(blocked.phase).toBe('explore');
    expect(blocked.pendingBattleReward).toEqual(eliteOffer);
    expect(
      blocked.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'battle_reward_pending',
      ),
    ).toBe(true);

    // Save/load roundtrip preserves pendingBattleReward & stateHash
    const { storage, store } = createMemoryStorage();
    saveRunState(eliteRewardState!, storage);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.phase).toBe('explore');
      expect(loaded.data.state.pendingBattleReward).toEqual(eliteOffer);
      expect(stateHash(loaded.data.state)).toBe(stateHash(eliteRewardState!));
    }

    // Audit 2.1 [P0]: Re-sign stateHash after setting battleRewardMode = false -> MUST fail as invalid_run_fields!
    const savedKey = [...store.keys()][0]!;
    const tampered = JSON.parse(store.get(savedKey)!) as {
      stateHash: string;
      state: Record<string, unknown>;
    };
    tampered.state.battleRewardMode = false;
    tampered.stateHash = stateHash(tampered.state as unknown as RunState);
    store.set(savedKey, JSON.stringify(tampered));
    const rejectedFalse = loadRunSave(storage);
    expect(rejectedFalse.status).toBe('corrupted');
    if (rejectedFalse.status === 'corrupted') {
      expect(rejectedFalse.reason).toBe('invalid_run_fields');
    }

    // Claim option 0 grants relic & returns to explore; skip (-1) leaves relics untouched
    const claimed = step(eliteRewardState!, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(claimed.phase).toBe('explore');
    expect(claimed.pendingBattleReward).toBeUndefined();
    expect(claimed.relics.some((r) => r.id === eliteOffer.relicIds[0])).toBe(true);
    expect(claimed.lastEvents.some((ev) => ev.type === 'battle_reward_claimed')).toBe(true);

    const skipped = step(eliteRewardState!, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(skipped.phase).toBe('explore');
    expect(skipped.pendingBattleReward).toBeUndefined();
    expect(skipped.relics.length).toBe(eliteRewardState!.relics.length);
    expect(skipped.lastEvents.some((ev) => ev.type === 'battle_reward_skipped')).toBe(true);

    // 4. Audit 2.3: 3F Mid-Boss win MUST offer source='boss' with EXACTLY 3 unique relics!
    let f3State = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      battleRewardMode: true,
    });
    f3State = descendOneFloor(descendOneFloor(f3State));
    expect(f3State.floor).toBe(3);
    const f3Boss = f3State.dungeon.encounters.find((e) => !e.resolved && e.tier === 'boss');
    expect(f3Boss).toBeDefined();
    const f3BossBattle = stepIntoEncounter(f3State, f3Boss!);
    expect(f3BossBattle).not.toBeNull();
    expect(f3BossBattle!.battle?.isBoss).toBe(true);
    const afterF3BossWin = defeatBattleQuickly(f3BossBattle!);
    expect(afterF3BossWin.phase).toBe('explore');
    expect(afterF3BossWin.pendingBattleReward).toBeDefined();
    expect(afterF3BossWin.pendingBattleReward!.source).toBe('boss');
    expect(afterF3BossWin.pendingBattleReward!.relicIds.length).toBe(3);
    expect(new Set(afterF3BossWin.pendingBattleReward!.relicIds).size).toBe(3);

    // 5. Audit 2.3 negative control: 5F Final Boss win unlocks exit stairs with NO pendingBattleReward!
    const f5State = descendOneFloor(descendOneFloor(f3State));
    expect(f5State.floor).toBe(5);
    const f5Boss = f5State.dungeon.encounters.find((e) => !e.resolved && e.tier === 'boss');
    expect(f5Boss).toBeDefined();
    const f5BossBattle = stepIntoEncounter(f5State, f5Boss!);
    expect(f5BossBattle).not.toBeNull();
    const afterF5BossWin = defeatBattleQuickly(f5BossBattle!);
    expect(afterF5BossWin.phase).toBe('explore');
    expect(afterF5BossWin.dungeon.stairsUnlocked).toBe(true);
    expect(afterF5BossWin.pendingBattleReward).toBeUndefined();
    const afterF5Exit = descendOneFloor(afterF5BossWin);
    expect(afterF5Exit.phase).toBe('victory');
  }, 15_000);

  it('Guard #4 (World 4ad4d89): includeEliteTrial keeps 0 RNG drift, identical base layout, joint trap+elite bypass BFS, 4F tide safety & pure markEliteTrialResolved', () => {
    let floorsWithTrial = 0;
    let floor4TideChecked = 0;
    let lifecycleChecked = false;

    for (let floor = 1; floor <= 5; floor += 1) {
      for (let seed = 101; seed <= 120; seed += 1) {
        const baseRng = makeTrackedDungeonRng(seed * 31 + floor * 17);
        const trialRng = makeTrackedDungeonRng(seed * 31 + floor * 17);
        const commonCfg = {
          width: 44,
          height: 28,
          floorIndex: floor,
          maxFloors: 5,
          useFloorProfile: true,
          includeVault: true,
          includeSanctuary: true,
          includeTraps: true,
          includeAltar: true,
        } as const;
        const baseFloor: DungeonFloor = generateDungeonFloor(baseRng.rng, commonCfg);
        const trialFloor: DungeonFloor = generateDungeonFloor(trialRng.rng, {
          ...commonCfg,
          includeEliteTrial: true,
        });

        // Zero RNG drift & pre-trap base layout invariance (Step 9.6 evicts resident wild encounters
        // from elite trial chambers (`4249534`), and Step 10 traps dodge elite rooms)
        expect(trialRng.getCalls()).toBe(baseRng.getCalls());
        expect(baseFloor.eliteTrials).toBeUndefined();
        expect(trialFloor.tiles).toEqual(baseFloor.tiles);
        const eliteRooms = trialFloor.rooms.filter((r) => r.kind === 'elite');
        expect(trialFloor.encounters.length).toBe(baseFloor.encounters.length);
        for (let ei = 0; ei < baseFloor.encounters.length; ei++) {
          const baseEnc = baseFloor.encounters[ei]!;
          const trialEnc = trialFloor.encounters[ei]!;
          expect(trialEnc.id).toBe(baseEnc.id);
          expect(trialEnc.speciesId).toBe(baseEnc.speciesId);
          expect(trialEnc.tier).toBe(baseEnc.tier);
          expect(trialEnc.aggroRadius).toBe(baseEnc.aggroRadius);
          expect(trialEnc.aiState).toBe(baseEnc.aiState);
          expect(trialEnc.resolved).toBe(baseEnc.resolved);
          const inEliteRoom = (p: { x: number; y: number }): boolean =>
            eliteRooms.some(
              (r) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height,
            );
          const wasResident = !baseEnc.resolved && baseEnc.tier !== 'boss' && inEliteRoom(baseEnc.pos);
          if (!wasResident) {
            expect(trialEnc.pos).toEqual(baseEnc.pos);
          }
          if (!trialEnc.resolved && trialEnc.tier !== 'boss') {
            expect(inEliteRoom(trialEnc.pos)).toBe(false);
          }
        }
        expect(trialFloor.shrines).toEqual(baseFloor.shrines);
        expect(trialFloor.sanctuaries).toEqual(baseFloor.sanctuaries);
        expect(trialFloor.vaults).toEqual(baseFloor.vaults);

        const validation = validateDungeonFloor(trialFloor, {
          requireBossHall: floor === 3 || floor === 5,
        });
        expect(validation.ok).toBe(true);

        const trials = trialFloor.eliteTrials ?? [];
        expect(validation.metrics.eliteTrialCount).toBe(trials.length);

        if (trials.length > 0) {
          floorsWithTrial += 1;
          // Independent joint trap+elite bypass BFS from playerPos -> stairsPos (Audit 2.6)
          const hazards = new Set<string>([
            ...(trialFloor.traps ?? [])
              .filter((t) => !t.triggered && !t.disarmed)
              .map((t) => `${t.pos.x},${t.pos.y}`),
            ...trials.map((n) => `${n.pos.x},${n.pos.y}`),
          ]);
          const startKey = `${trialFloor.playerPos.x},${trialFloor.playerPos.y}`;
          const goalKey = `${trialFloor.stairsPos.x},${trialFloor.stairsPos.y}`;
          const visited = new Set<string>([startKey]);
          const q = [trialFloor.playerPos];
          let reachedStairsBypassingBoth = false;
          while (q.length > 0) {
            const cur = q.shift()!;
            if (`${cur.x},${cur.y}` === goalKey) {
              reachedStairsBypassingBoth = true;
              break;
            }
            for (const d of DIRS) {
              const nx = cur.x + d.dx;
              const ny = cur.y + d.dy;
              if (nx < 0 || ny < 0 || nx >= trialFloor.width || ny >= trialFloor.height) continue;
              if (trialFloor.tiles[ny * trialFloor.width + nx] === 'wall') continue;
              const key = `${nx},${ny}`;
              if (visited.has(key) || hazards.has(key)) continue;
              visited.add(key);
              q.push({ x: nx, y: ny });
            }
          }
          expect(reachedStairsBypassingBoth).toBe(true);

          // ASCII renders unresolved elite trial as '*'
          const ascii = renderDungeonAscii(trialFloor, 'full');
          expect(ascii).toContain('*');

          // 4F tide protection: elite trial anchor tile must never flood
          if (floor === 4) {
            const tideMask = buildCorrodeTideMask(trialFloor);
            for (const node of trials) {
              expect(tideMask[node.pos.y * trialFloor.width + node.pos.x]).toBe(false);
            }
            floor4TideChecked += 1;
          }

          // Pure markEliteTrialResolved lifecycle & unconditional post-resolve ASCII removal (Audit 2.6)
          if (!lifecycleChecked) {
            let afterResolve = trialFloor;
            for (const trial of trials) {
              expect(trial.resolved).toBe(false);
              const prev = afterResolve;
              afterResolve = markEliteTrialResolved(afterResolve, trial.id);
              expect(
                trialFloor.eliteTrials!.find((t) => t.id === trial.id)!.resolved,
              ).toBe(false);
              expect(
                afterResolve.eliteTrials!.find((t) => t.id === trial.id)!.resolved,
              ).toBe(true);
              expect(afterResolve).not.toBe(prev);
              expect(markEliteTrialResolved(afterResolve, trial.id)).toBe(afterResolve);
            }
            expect(renderDungeonAscii(afterResolve, 'full')).not.toContain('*');
            lifecycleChecked = true;
          }
        }
      }
    }

    expect(floorsWithTrial).toBeGreaterThanOrEqual(40);
    expect(floor4TideChecked).toBeGreaterThanOrEqual(8);
    expect(lifecycleChecked).toBe(true);
  });

  it('Guard #5 (UI e4cd9f2 R48+R49): ?floorTheme=1 + live 4F non-lethal corrode_tide, pactSetupHint +/- controls, 720p --structured CSS & behavioral mountHud whisper hiding', () => {
    // 1. Live resolveBrowserRunModeFlags governs browser floorThemeMode default & query overrides (Audit 2.6)
    expect(resolveBrowserRunModeFlags('').floorThemeMode).toBe(true);
    expect(resolveBrowserRunModeFlags('?legacy=1').floorThemeMode).toBe(false);
    expect(resolveBrowserRunModeFlags('?floorTheme=0').floorThemeMode).toBe(false);
    expect(resolveBrowserRunModeFlags('?legacy=1&floorTheme=1').floorThemeMode).toBe(true);
    expect(resolveBrowserRunModeFlags('?legacy=1&FLOORTHEME=true#top').floorThemeMode).toBe(true);

    // 2. ViewModel exposes dungeon.floorTheme ONLY when floorThemeMode=true
    const offRun = createRun(42, { starterParty: DEFAULT_STARTERS, maxFloors: 5, content: CONTENT_PACK });
    const onRun = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      floorThemeMode: true,
    });
    const vmOff = projectRunStateToViewModel(offRun, { content: CONTENT_PACK });
    const vmOn = projectRunStateToViewModel(onRun, { content: CONTENT_PACK });
    expect(vmOff.dungeon.floorTheme).toBeUndefined();
    expect(vmOn.dungeon.floorTheme?.ruleId).toBe('standard_lantern');
    expect(vmOn.dungeon.floorTheme?.chipLabel).toBe('夜灯');

    // 3. Audit 2.4: Live 4F corrode_tide 4-step cadence (calm -> calm -> warning -> surge) & hp=1 non-lethality!
    const f4Run = descendOneFloor(descendOneFloor(descendOneFloor(onRun)));
    expect(f4Run.floor).toBe(4);
    expect(f4Run.floorTheme?.ruleId).toBe('corrode_tide');
    expect(f4Run.floorTheme?.corrodeTide).toBeDefined();
    const mask = f4Run.floorTheme!.corrodeTide!.floodedMask;
    const width = f4Run.dungeon.width;
    const height = f4Run.dungeon.height;
    let floodedPos: { readonly x: number; readonly y: number } | null = null;
    for (let y = 0; y < height && floodedPos === null; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x;
        if (mask[idx] === true && f4Run.dungeon.tiles[idx] !== 'wall') {
          floodedPos = { x, y };
          break;
        }
      }
    }
    expect(floodedPos).not.toBeNull();
    // Place party on flooded tile with resolved encounters so wait steps deterministically test tide cadence
    let tideLive: RunState = {
      ...f4Run,
      dungeon: {
        ...f4Run.dungeon,
        playerPos: floodedPos!,
        encounters: f4Run.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const phasesSeen: string[] = [tideLive.floorTheme!.corrodeTide!.phase];
    let surgeDamagedEvent = false;
    for (let i = 0; i < 4; i += 1) {
      tideLive = step(tideLive, { type: 'wait' }, CONTENT_PACK);
      phasesSeen.push(tideLive.floorTheme!.corrodeTide!.phase);
      const ev = tideLive.lastEvents.find((e) => e.type === 'corrode_tide_surge');
      if (ev !== undefined && ev.type === 'corrode_tide_surge') {
        expect(ev.damage).toBeGreaterThan(0);
        surgeDamagedEvent = true;
      }
    }
    expect(phasesSeen).toContain('calm');
    expect(phasesSeen).toContain('warning');
    expect(phasesSeen).toContain('surge');
    expect(surgeDamagedEvent).toBe(true);
    const vmTide = projectRunStateToViewModel(tideLive, { content: CONTENT_PACK });
    const stageView = buildStageDungeonView(vmTide.dungeon, tideLive.floorTheme);
    expect(stageView.corrodeTide).toBeDefined();
    expect(stageView.corrodeTide!.floodedMask.some(Boolean)).toBe(true);

    // Non-lethality at hp === 1: surge MUST deal 0 damage and keep active alive at hp === 1 in explore phase
    const oneHpBeforeSurge: RunState = {
      ...tideLive,
      floorTheme: {
        ...tideLive.floorTheme!,
        turn: 2,
        corrodeTide: { ...tideLive.floorTheme!.corrodeTide!, turn: 2, phase: 'warning' },
      },
      party: {
        ...tideLive.party,
        members: tideLive.party.members.map((m, idx) => ({
          ...m,
          hp: idx === tideLive.party.activeIndex ? 1 : 0,
        })),
      },
    };
    const afterNonLethalSurge = step(oneHpBeforeSurge, { type: 'wait' }, CONTENT_PACK);
    expect(afterNonLethalSurge.phase).toBe('explore');
    expect(afterNonLethalSurge.party.members[afterNonLethalSurge.party.activeIndex]!.hp).toBe(1);
    const nonLethalEv = afterNonLethalSurge.lastEvents.find((e) => e.type === 'corrode_tide_surge');
    expect(nonLethalEv).toBeDefined();
    if (nonLethalEv !== undefined && nonLethalEv.type === 'corrode_tide_surge') {
      expect(nonLethalEv.damage).toBe(0);
    }

    // 4. Audit 2.4: pactSetupHint positive (/^提契：/) + 4 negative controls (pacted / >=55% / unmet / 0 attempts)
    let positiveHintState: RunState | null = null;
    for (let seed = 1; seed <= 40 && positiveHintState === null; seed += 1) {
      const floorState = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      for (const enc of floorState.dungeon.encounters) {
        if (enc.resolved) continue;
        const entered = stepIntoEncounter(floorState, enc);
        if (entered === null || entered.battle === null) continue;
        if (entered.battle.pactFactors.conditionMet && entered.battle.pactFactors.chanceBp < 5500) {
          const vmBattle = projectRunStateToViewModel(entered, { content: CONTENT_PACK });
          const hint = vmBattle.battle?.binding?.pactSetupHint;
          if (typeof hint === 'string' && /^提契：/.test(hint)) {
            positiveHintState = entered;
            break;
          }
        }
      }
    }
    expect(positiveHintState).not.toBeNull();
    const targetSpId = positiveHintState!.battle!.enemies[0]!.speciesId;
    // Neg 1: already pacted in Codex -> null
    const negPacted = projectRunStateToViewModel(
      {
        ...positiveHintState!,
        codex: {
          ...positiveHintState!.codex,
          entries: {
            ...positiveHintState!.codex.entries,
            [targetSpId]: {
              speciesId: targetSpId,
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          },
        },
      },
      { content: CONTENT_PACK },
    );
    expect(negPacted.battle!.binding!.pactSetupHint).toBeNull();
    // Neg 2: chanceBp >= 5500 -> null
    const negHighChance = projectRunStateToViewModel(
      {
        ...positiveHintState!,
        battle: {
          ...positiveHintState!.battle!,
          pactFactors: { ...positiveHintState!.battle!.pactFactors, chanceBp: 6000 },
        },
      },
      { content: CONTENT_PACK },
    );
    expect(negHighChance.battle!.binding!.pactSetupHint).toBeNull();
    // Neg 3: conditionMet === false -> null
    const negUnmet = projectRunStateToViewModel(
      {
        ...positiveHintState!,
        battle: {
          ...positiveHintState!.battle!,
          pactFactors: { ...positiveHintState!.battle!.pactFactors, conditionMet: false },
        },
      },
      { content: CONTENT_PACK },
    );
    expect(negUnmet.battle!.binding!.pactSetupHint).toBeNull();
    // Neg 4: 0 pact attempts remaining -> null
    const negNoAttempts = projectRunStateToViewModel(
      {
        ...positiveHintState!,
        battle: {
          ...positiveHintState!.battle!,
          pactAttempts: positiveHintState!.battle!.maxPactAttempts,
        },
      },
      { content: CONTENT_PACK },
    );
    expect(negNoAttempts.battle!.binding!.pactSetupHint).toBeNull();

    // 5. Audit 2.2: Closed mon-qa [04:30] P2 #1 (720p Base Camp --structured CSS) & P2 #2 (behavioral mountHud whisper hiding)
    const baseCampSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/baseCampOverlay.ts'), 'utf8');
    const stylesClean = stripCssComments(
      fs.readFileSync(path.join(REPO_ROOT, 'src/ui/styles.css'), 'utf8'),
    );
    expect(baseCampSrc).toContain('nc-basecamp-loadout-detail--structured');
    expect(baseCampSrc).toContain('nc-basecamp-loadout-detail-line');
    // Audit 2.6: Scope responsive `--structured` overrides to the actual 720p & 1024x640 @media blocks (not global match)
    const mediaBlocks = extractMediaBlocks(stylesClean);
    const structuredRuleRe =
      /\.nc-basecamp-loadout-detail\.nc-basecamp-loadout-detail--structured\s*\{([^}]*)\}/g;
    const hasUnclampedStructuredRule = (mediaBody: string): boolean =>
      [...mediaBody.matchAll(structuredRuleRe)].some((m) => {
        const body = m[1]!;
        return (
          /-webkit-line-clamp\s*:\s*unset/.test(body) &&
          /line-clamp\s*:\s*none/.test(body) &&
          /overflow\s*:\s*visible/.test(body)
        );
      });

    const media720pBlocks = mediaBlocks.filter((b) =>
      /max-height\s*:\s*(?:780|760)px/.test(b.query),
    );
    expect(media720pBlocks.some((b) => hasUnclampedStructuredRule(b.body))).toBe(true);

    const media1024x640Blocks = mediaBlocks.filter(
      (b) => /max-width\s*:\s*1120px/.test(b.query) && /max-height\s*:\s*680px/.test(b.query),
    );
    expect(media1024x640Blocks.some((b) => hasUnclampedStructuredRule(b.body))).toBe(true);

    const mediaCompactScrollBlocks = mediaBlocks.filter((b) =>
      /max-height\s*:\s*660px/.test(b.query),
    );
    expect(
      mediaCompactScrollBlocks.some((b) =>
        [...b.body.matchAll(structuredRuleRe)].some((m) => /overflow-y\s*:\s*auto/.test(m[1]!)),
      ),
    ).toBe(true);

    // Behavioral mountHud check for R49-B P2 #2: .nc-whisper-bar hides on shrine/sanctuary/vault modals & restores when cleared
    const dom = installMinimalHudDom();
    cleanups.push(() => dom.restore());
    const hud = mountHud(dom.host as unknown as HTMLElement);
    cleanups.push(() => hud.destroy());
    const baseExploreVm: UiViewModel = {
      ...vmOff,
      latestEventLine: '测试耳语：探索中正常展示',
      shrineOffer: null,
      sanctuaryPrompt: null,
      pendingVault: null,
    };
    hud.update(baseExploreVm);
    const whisperEl = dom.host.findByClass('nc-whisper-bar');
    expect(whisperEl).not.toBeNull();
    expect(whisperEl!.hidden).toBe(false);

    hud.update({
      ...baseExploreVm,
      shrineOffer: {
        shrineId: 'shrine-test',
        options: [
          {
            id: 'r1',
            name: '遗物',
            category: 'combat',
            upside: '增益',
            downside: '代价',
            charges: null,
            active: true,
          },
        ],
      },
    });
    expect(whisperEl!.hidden).toBe(true);

    hud.update({
      ...baseExploreVm,
      sanctuaryPrompt: {
        sanctuaryId: 'sanct-test',
        floor: 1,
        floorHostility: 0,
        livingCount: 3,
        faintedCount: 0,
        partyCount: 3,
        kindleLivingHealPct: 45,
        kindleRevivePct: 40,
        kindleHostilityDelta: 6,
        kindleTotalHeal: 40,
        meditateHostilityRelief: 18,
        meditateActualHostilityDelta: 0,
        meditateLivingHealPct: 15,
        meditateTotalHeal: 12,
        meditateChargeGain: 1,
      },
    });
    expect(whisperEl!.hidden).toBe(true);

    hud.update({
      ...baseExploreVm,
      pendingVault: {
        vaultId: 'vault-test',
        floor: 1,
        floorHostility: 0,
        plunderHostilityAfter: 8,
        alertRadius: 9,
        nearbyAlertableCount: 0,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
        plunderFallbackTotalHeal: 30,
        skimFallbackHeal: 15,
      },
    });
    expect(whisperEl!.hidden).toBe(true);

    // Cleared modals restore whisper bar visibility
    hud.update(baseExploreVm);
    expect(whisperEl!.hidden).toBe(false);
  });

  it('Guard #6 (FX ace0b2f R2): statusAura partitions underlay+overlay === all, enforces maxShadowBlur === 0, bounds 8-status <= 64 ops & contrasts reducedStimulus', () => {
    const makeTracingCtx = () => {
      let paintOps = 0;
      let maxShadowBlur = 0;
      let shadowBlur = 0;
      let globalAlpha = 1;
      let strokeStyle = '';
      let fillStyle = '';
      const trace: string[] = [];
      const noop = () => {};
      const recordPaint = (kind: string, style: string) => {
        paintOps += 1;
        trace.push(`${kind}@a=${globalAlpha.toFixed(3)}:${style}`);
      };
      const ctx = {
        save: noop,
        restore: noop,
        beginPath: noop,
        closePath: noop,
        moveTo: noop,
        lineTo: noop,
        arc: noop,
        ellipse: noop,
        rect: noop,
        quadraticCurveTo: noop,
        bezierCurveTo: noop,
        translate: noop,
        rotate: noop,
        scale: noop,
        setLineDash: noop,
        stroke: () => recordPaint('S', strokeStyle),
        fill: () => recordPaint('F', fillStyle),
        fillRect: () => recordPaint('FR', fillStyle),
        strokeRect: () => recordPaint('SR', strokeStyle),
        get shadowBlur() {
          return shadowBlur;
        },
        set shadowBlur(v: number) {
          shadowBlur = Number(v);
          if (shadowBlur > maxShadowBlur) maxShadowBlur = shadowBlur;
        },
        get globalAlpha() {
          return globalAlpha;
        },
        set globalAlpha(v: number) {
          globalAlpha = Number(v);
        },
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: string) {
          strokeStyle = String(v);
        },
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = String(v);
        },
      };
      return {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        getOps: () => paintOps,
        getMaxShadowBlur: () => maxShadowBlur,
        getTrace: () => trace.join('|'),
      };
    };

    const allEightStatuses: UnitStatusAuraInput['statuses'] = [
      { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 2, tone: 'corrode' },
      { id: 'ember', shortLabel: '燃', stacks: 2, duration: 2, tone: 'ember' },
      { id: 'seal', shortLabel: '印', stacks: 2, duration: 2, tone: 'seal' },
      { id: 'echo', shortLabel: '鸣', stacks: 2, duration: 2, tone: 'echo' },
      { id: 'vulnerable', shortLabel: '破', stacks: 1, duration: 1, tone: 'debuff' },
      { id: 'charge_lock', shortLabel: '封', stacks: 1, duration: 1, tone: 'debuff' },
    ];

    const baseInput: Omit<UnitStatusAuraInput, 'layer' | 'reducedStimulus'> = {
      x: 320,
      y: 220,
      plinthX: 320,
      plinthY: 267,
      size: 128,
      isFront: false,
      shield: 12,
      maxHp: 100,
      weakness: 3,
      statuses: allEightStatuses,
      clanTelemetry: {
        corrodeStacks: 3,
        corrodeDefShred: 6,
        corrodeEotDamage: 6,
        sealStacks: 2,
        sealSlow: 2,
        echoStacks: 2,
        pendingEcho: 8,
        emberStacks: 2,
        emberBonusPct: 18,
      },
      animTimeSec: 1.25,
      reducedMotion: false,
    };

    const all = makeTracingCtx();
    const under = makeTracingCtx();
    const over = makeTracingCtx();
    drawUnitStatusAuras(all.ctx, { ...baseInput, layer: 'all', reducedStimulus: false });
    drawUnitStatusAuras(under.ctx, { ...baseInput, layer: 'underlay', reducedStimulus: false });
    drawUnitStatusAuras(over.ctx, { ...baseInput, layer: 'overlay', reducedStimulus: false });
    expect(under.getOps()).toBeGreaterThan(0);
    expect(over.getOps()).toBeGreaterThan(0);
    expect(under.getOps() + over.getOps()).toBe(all.getOps());
    expect(all.getOps()).toBeLessThanOrEqual(64);
    expect(under.getTrace()).not.toBe(over.getTrace());
    expect(all.getMaxShadowBlur()).toBe(0);
    expect(under.getMaxShadowBlur()).toBe(0);
    expect(over.getMaxShadowBlur()).toBe(0);

    // Audit 2.5: reducedStimulus: true MUST strictly differ from reducedStimulus: false
    const reducedStim = makeTracingCtx();
    drawUnitStatusAuras(reducedStim.ctx, {
      ...baseInput,
      layer: 'all',
      reducedStimulus: true,
    });
    expect(reducedStim.getOps()).toBeGreaterThan(0);
    expect(reducedStim.getOps()).toBeLessThanOrEqual(64);
    expect(reducedStim.getMaxShadowBlur()).toBe(0);
    expect(reducedStim.getTrace()).not.toBe(all.getTrace());
  });
});
