/**
 * Regression guards for newly landed R46/R47 UI, Core (trapMode / floorThemeMode /
 * dedupeFloorEncounters / settlement unlockGoals), and World (Turn-1 zero-ambush fairness)
 * contracts on `main @ 7f3a401`.
 *
 * All guards are behavioral and dynamically derived from `CONTENT_PACK` / public APIs
 * (zero hardcoded live balance values, zero fragile prose matching).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  createDefaultMetaProgress,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../../src/save/storage';
import { resolveNextSettlementUnlockGoal } from '../../src/save/unlockGoals';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type DungeonFloor,
  type RunState,
  type StarterCreatureSpec,
  type TileKind,
} from '../../src/sim/index';
import { computeFloorTelemetry } from '../../src/ui/floorTelemetry';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';

const DEFAULT_STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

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

// =============================================================================
// Minimal Headless DOM Stub for Guard #1 (`mountHud` R46-B hudAlpha < 1)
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
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: StubElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Element', {
    value: StubElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', {
    value: StubElement,
    configurable: true,
    writable: true,
  });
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

describe('Regression guards for R46/R47 UI, Core multi-mode & World fairness (main @ 7f3a401)', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('Guard #1 (R46-B): mountHud keeps .nc-binding-bar opacity & pointerEvents=none until hudAlpha >= 1', () => {
    const dom = installMinimalHudDom();
    cleanups.push(() => dom.restore());

    const hud = mountHud(dom.host as unknown as HTMLElement);
    cleanups.push(() => hud.destroy());

    // Enter a real live battle via createRun + teleport onto first Floor 1 encounter
    const run = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    });
    const firstEnc = run.dungeon.encounters.find((e) => !e.resolved);
    expect(firstEnc).toBeDefined();
    // Place player 1 step left/right/up/down from encounter on a walkable neighbor and move onto it
    const dirs = [
      { dir: 'right' as const, dx: -1, dy: 0 },
      { dir: 'left' as const, dx: 1, dy: 0 },
      { dir: 'down' as const, dx: 0, dy: -1 },
      { dir: 'up' as const, dx: 0, dy: 1 },
    ];
    let battleState: RunState | null = null;
    for (const d of dirs) {
      const px = firstEnc!.pos.x + d.dx;
      const py = firstEnc!.pos.y + d.dy;
      if (
        px >= 0 &&
        py >= 0 &&
        px < run.dungeon.width &&
        py < run.dungeon.height &&
        run.dungeon.tiles[py * run.dungeon.width + px] !== 'wall'
      ) {
        const staged: RunState = {
          ...run,
          dungeon: { ...run.dungeon, playerPos: { x: px, y: py } },
        };
        const stepped = step(staged, { type: 'move', dir: d.dir }, CONTENT_PACK);
        if (stepped.phase === 'battle') {
          battleState = stepped;
          break;
        }
      }
    }
    expect(battleState?.phase).toBe('battle');

    const vm = projectRunStateToViewModel(battleState!, { content: CONTENT_PACK });
    expect(typeof hud.setBattleHudAlpha).toBe('function');

    // Follow real battle-entrance fade-in order (0.005 -> 0.995 -> 1) so setBattleHudAlpha(1)
    // MUST actively clear inline opacity='0.995' and pointerEvents='none' (cannot be masked by 0.005)!
    hud.update(vm, { battleHudAlpha: 0.005 });
    const bindingBar = dom.host.findByClass('nc-binding-bar');
    expect(bindingBar).not.toBeNull();
    expect(bindingBar!.hidden).toBe(true);

    // At hudAlpha=0.995 (< 1), R46-B MUST keep both inline opacity AND pointerEvents='none'!
    hud.setBattleHudAlpha!(0.995);
    expect(bindingBar!.hidden).toBe(false);
    expect(bindingBar!.style.opacity).toBe('0.995');
    expect(bindingBar!.style.pointerEvents).toBe('none');

    // Transition directly 0.995 -> 1: BOTH inline opacity and pointerEvents MUST actively clear!
    hud.setBattleHudAlpha!(1);
    expect(bindingBar!.hidden).toBe(false);
    expect(bindingBar!.style.opacity).toBe('');
    expect(bindingBar!.style.pointerEvents).toBe('');
  });

  it('Guard #2 (R47): computeFloorTelemetry enforces fog-of-war anti-spoiler for vaults and traps', () => {
    const w = 6;
    const h = 4;
    const tiles: TileKind[] = new Array<TileKind>(w * h).fill('floor');
    const explored = new Array<boolean>(w * h).fill(false);
    explored[1 * w + 1] = true; // explored cell (1,1)
    explored[1 * w + 2] = true; // explored cell (2,1)
    explored[1 * w + 3] = true; // explored cell (3,1)

    const floor: DungeonFloor = {
      floorIndex: 1,
      isBossFloor: false,
      rooms: [],
      visionRadius: 4,
      width: w,
      height: h,
      tiles,
      explored,
      visible: explored,
      playerPos: { x: 1, y: 1 },
      stairsPos: { x: 5, y: 3 },
      stairsUnlocked: false,
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [
        { id: 'v_seen_open', pos: { x: 1, y: 1 }, opened: true, alertRadius: 6 },
        { id: 'v_seen_closed', pos: { x: 2, y: 1 }, opened: false, alertRadius: 6 },
        { id: 'v_fog_closed', pos: { x: 5, y: 2 }, opened: false, alertRadius: 6 },
      ],
      traps: [
        { id: 't_seen_active', pos: { x: 2, y: 1 }, kind: 'corrode_snare', triggered: false, disarmed: false, visible: true },
        { id: 't_seen_hidden', pos: { x: 3, y: 1 }, kind: 'corrode_snare', triggered: false, disarmed: false, visible: false },
        { id: 't_seen_triggered', pos: { x: 1, y: 1 }, kind: 'ember_vent', triggered: true, disarmed: false, visible: true },
        { id: 't_seen_disarmed', pos: { x: 3, y: 1 }, kind: 'spike_plate', triggered: false, disarmed: true, visible: true },
        { id: 't_fog_active', pos: { x: 4, y: 3 }, kind: 'spike_plate', triggered: false, disarmed: false, visible: true },
      ],
    };

    const telBefore = computeFloorTelemetry(floor);
    expect(telBefore.discoveredUnopenedVaults).toBe(1);
    expect(telBefore.discoveredActiveTraps).toBe(1);
    expect(telBefore.stairsStatus).toBe('undiscovered');

    // Triggering the sole explored active trap and opening the sole explored vault drops both fields (omitted when 0)
    const telAfter = computeFloorTelemetry({
      ...floor,
      vaults: floor.vaults!.map((v) => (v.id === 'v_seen_closed' ? { ...v, opened: true } : v)),
      traps: floor.traps!.map((t) => (t.id === 't_seen_active' ? { ...t, triggered: true } : t)),
    });
    expect(telAfter.discoveredUnopenedVaults).toBeUndefined();
    expect(telAfter.discoveredActiveTraps).toBeUndefined();
  });

  it('Guard #3 (Core): 4-mode combined run (vault + trap + floorTheme + dedupe) eliminates mirror pairs, roundtrips save/load & blocks hash-resigned anti-tamper bypass', () => {
    const collectFloor1CommonBattlePairKeys = (run: RunState): string[] => {
      const dirs = [
        { dir: 'right' as const, dx: -1, dy: 0 },
        { dir: 'left' as const, dx: 1, dy: 0 },
        { dir: 'down' as const, dx: 0, dy: -1 },
        { dir: 'up' as const, dx: 0, dy: 1 },
      ];
      const keys: string[] = [];
      for (const node of run.dungeon.encounters) {
        if (node.tier !== 'common' || node.resolved) continue;
        let battleRun: RunState | null = null;
        for (const d of dirs) {
          const px = node.pos.x + d.dx;
          const py = node.pos.y + d.dy;
          if (
            px >= 0 &&
            py >= 0 &&
            px < run.dungeon.width &&
            py < run.dungeon.height &&
            run.dungeon.tiles[py * run.dungeon.width + px] !== 'wall'
          ) {
            const staged: RunState = {
              ...run,
              dungeon: { ...run.dungeon, playerPos: { x: px, y: py } },
            };
            const stepped = step(staged, { type: 'move', dir: d.dir }, CONTENT_PACK);
            if (stepped.phase === 'battle' && stepped.battle !== null) {
              battleRun = stepped;
              break;
            }
          }
        }
        expect(battleRun).not.toBeNull();
        expect(battleRun!.battle).not.toBeNull();
        keys.push([...battleRun!.battle!.enemies.map((e) => e.speciesId)].sort().join('+'));
      }
      return keys;
    };

    const sharedLoadout = {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      rollStarterAffixes: true,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
    } as const;

    // Dynamically find the first seed in [1..200] where baseline (without dedupe) has a Floor 1 collision
    // so Guard #3 never flakes if Batch 6A / future encounter edits shift any single hardcoded seed!
    let collidingSeed: number | null = null;
    let baselineKeys: string[] = [];
    for (let candidateSeed = 1; candidateSeed <= 200; candidateSeed += 1) {
      const candidateRun = createRun(candidateSeed, sharedLoadout);
      const keys = collectFloor1CommonBattlePairKeys(candidateRun);
      if (keys.length >= 2 && new Set(keys).size < keys.length) {
        collidingSeed = candidateSeed;
        baselineKeys = keys;
        break;
      }
    }
    expect(collidingSeed).not.toBeNull();
    expect(new Set(baselineKeys).size).toBeLessThan(baselineKeys.length);

    // WITH dedupeFloorEncounters: true on the exact same colliding seed, 0 duplicate resolved enemy compositions!
    const state = createRun(collidingSeed!, { ...sharedLoadout, dedupeFloorEncounters: true });
    expect(state.vaultMode).toBe(true);
    expect(state.trapMode).toBe(true);
    expect(state.floorThemeMode).toBe(true);
    expect(state.dedupeFloorEncounters).toBe(true);
    expect(state.floorTheme).toBeDefined();

    const dedupedKeys = collectFloor1CommonBattlePairKeys(state);
    expect(dedupedKeys.length).toBe(baselineKeys.length);
    expect(new Set(dedupedKeys).size).toBe(dedupedKeys.length);

    // Save & reload roundtrip preserves exact stateHash
    const storage = new MemoryStorage();
    const saved = saveRunState(state, storage);
    expect(saved.ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(state));
      expect(loaded.data.state.trapMode).toBe(true);
      expect(loaded.data.state.floorThemeMode).toBe(true);
      expect(loaded.data.state.dedupeFloorEncounters).toBe(true);
    }

    // Anti-tamper guard: even a RE-SIGNED payload with `dedupeFloorEncounters: false` MUST fail
    // schema validation specifically with `reason === 'invalid_run_fields'` (cannot mask via hash mismatch)!
    const rawKey = Array.from(storage.map.keys())[0]!;
    const parsed = JSON.parse(storage.map.get(rawKey)!) as {
      state: RunState & Record<string, unknown>;
      stateHash: string;
    };
    const tamperedState = { ...parsed.state, dedupeFloorEncounters: false } as unknown as RunState;
    parsed.state = tamperedState as RunState & Record<string, unknown>;
    parsed.stateHash = stateHash(tamperedState);
    storage.map.set(rawKey, JSON.stringify(parsed));
    const tampered = loadRunSave(storage);
    expect(tampered.status).toBe('corrupted');
    if (tampered.status === 'corrupted') {
      expect(tampered.reason).toBe('invalid_run_fields');
    }
  });

  it('Guard #4 (World): 40 seeds with all 4 modes have zero Turn-1 enemy ambushes and reachable stairs', () => {
    for (let seed = 100; seed < 140; seed += 1) {
      const run = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        maxFloors: 5,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
      });
      const d = run.dungeon;
      const start = d.playerPos;

      // Turn-1 ambush guard: taking a neutral `wait` action on Turn 1 MUST NOT immediately pull a roamer into battle!
      const afterWait = step(run, { type: 'wait' }, CONTENT_PACK);
      expect(afterWait.phase).toBe('explore');
      for (const enc of d.encounters) {
        if (enc.resolved) continue;
        const dist = Math.abs(enc.pos.x - start.x) + Math.abs(enc.pos.y - start.y);
        expect(dist).toBeGreaterThan(1);
      }

      // BFS reachability from playerPos to stairsPos
      const visited = new Set<string>([`${start.x},${start.y}`]);
      const queue = [start];
      let reachedStairs = false;
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur.x === d.stairsPos.x && cur.y === d.stairsPos.y) {
          reachedStairs = true;
          break;
        }
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = cur.x + dx;
          const ny = cur.y + dy;
          if (nx < 0 || ny < 0 || nx >= d.width || ny >= d.height) continue;
          if (d.tiles[ny * d.width + nx] === 'wall') continue;
          const k = `${nx},${ny}`;
          if (!visited.has(k)) {
            visited.add(k);
            queue.push({ x: nx, y: ny });
          }
        }
      }
      expect(reachedStairs).toBe(true);
    }
  });

  it('Guard #5 (Core): resolveNextSettlementUnlockGoal counts down dynamically and skips already-unlocked rules', () => {
    // 1. Live CONTENT_PACK smoke check: fresh meta always exposes a valid locked goal with remaining >= 1
    const liveMeta = createDefaultMetaProgress(CONTENT_PACK);
    const liveGoal = resolveNextSettlementUnlockGoal(liveMeta.codex, CONTENT_PACK, liveMeta);
    expect(liveGoal).not.toBeNull();
    expect(liveGoal!.remaining).toBeGreaterThanOrEqual(1);

    // 2. Deterministic synthetic unlock-rule subset (immune to future CONTENT_PACK rule ordering changes):
    //    Rule A requires 3 corrode species (for a non-default corrode starter); Rule B requires 5 total species.
    const defaultStarterSet = new Set(CONTENT_PACK.defaultStarterSpeciesIds ?? []);
    const corrodeSpecies = CONTENT_PACK.species.filter((sp) => sp.clan === 'corrode').map((sp) => sp.id);
    const nonDefaultCorrode = corrodeSpecies.find((id) => !defaultStarterSet.has(id));
    expect(corrodeSpecies.length).toBeGreaterThanOrEqual(3);
    expect(nonDefaultCorrode).toBeDefined();
    const syntheticPack = {
      ...CONTENT_PACK,
      unlockRules: [
        {
          id: 'syn_rule_corrode_3',
          order: 1,
          title: '蚀渊试炼首发',
          conditionLabel: '蚀渊族入谱满 3 种',
          condition: { kind: 'clan_bound_count' as const, clan: 'corrode' as const, count: 3 },
          reward: { kind: 'starter_species' as const, speciesId: nonDefaultCorrode! },
        },
        {
          id: 'syn_rule_codex_5',
          order: 2,
          title: '五谱行夜遗物',
          conditionLabel: '总兽谱入谱满 5 种',
          condition: { kind: 'codex_bound_count' as const, count: 5 },
          reward: { kind: 'starting_relic' as const, relicId: CONTENT_PACK.relics[0]!.id },
        },
      ],
    };

    const makeEntries = (ids: readonly string[]): Record<string, CodexEntry> => {
      const entries: Record<string, CodexEntry> = {};
      for (const id of ids) {
        entries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
      }
      return entries;
    };
    const makeCodex = (ids: readonly string[]) => {
      const entries = makeEntries(ids);
      return {
        ...liveMeta.codex,
        entries,
        pactedSpeciesCount: ids.length,
      };
    };

    const emptyCodex = makeCodex([]);
    const synMeta = { ...liveMeta, unlockedStarterIds: [], unlockedStartingRelicIds: [], unlockedRuleIds: [], codex: emptyCodex };
    const goal0 = resolveNextSettlementUnlockGoal(emptyCodex, syntheticPack, synMeta);
    expect(goal0).not.toBeNull();
    expect(goal0!.id).toBe('syn_rule_corrode_3');
    expect(goal0!.remaining).toBe(3);

    // Intermediate countdown: binding 1 corrode species MUST decrement remaining 3 -> 2 for the same rule!
    const midCodex = makeCodex(corrodeSpecies.slice(0, 1));
    const goalMid = resolveNextSettlementUnlockGoal(midCodex, syntheticPack, { ...synMeta, codex: midCodex });
    expect(goalMid).not.toBeNull();
    expect(goalMid!.id).toBe('syn_rule_corrode_3');
    expect(goalMid!.remaining).toBe(2);

    // Completing Rule A (3 corrode species) MUST skip Rule A and advance cleanly to Rule B (remaining = 5 - 3 = 2)!
    const fullCodex = makeCodex(corrodeSpecies.slice(0, 3));
    const goalAfter = resolveNextSettlementUnlockGoal(fullCodex, syntheticPack, { ...synMeta, codex: fullCodex });
    expect(goalAfter).not.toBeNull();
    expect(goalAfter!.kind).toBe('starting_relic');
    expect(goalAfter!.id).toBe('syn_rule_codex_5');
    expect(goalAfter!.remaining).toBe(2);
  });

  it('Guard #6 (R46-A): src/ui/styles.css contains zero active backdrop-filter blur rules', () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const cssPath = path.resolve(thisDir, '..', '..', 'src', 'ui', 'styles.css');
    const cssRaw = fs.readFileSync(cssPath, 'utf8');
    const activeCss = stripCssComments(cssRaw);
    expect(activeCss).not.toMatch(/backdrop-filter\s*:\s*[^;{}]*blur\s*\(/i);
    expect(activeCss).not.toMatch(/-webkit-backdrop-filter\s*:\s*[^;{}]*blur\s*\(/i);
  });
});
