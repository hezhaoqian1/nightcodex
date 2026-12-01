import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { drawCreature } from '../src/render/creatures';
import { drawDungeonViewport } from '../src/render/tiles';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  hasCodexChanged,
  isResumablePhase,
  loadMetaSave,
  loadRunSave,
  mergeMetaFromRun,
  resolveBootPlan,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  resolveSkillDispatchTargetIndex,
  shouldIdleRedrawStage,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';

// =============================================================================
// Helpers
// =============================================================================

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

function enterFirstBattle(seed: number, starterParty: readonly { readonly speciesId: string }[]): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected encounter on floor 1');

  // BFS to encounter position
  const { width, height, tiles } = state.dungeon;
  const startIdx = state.dungeon.playerPos.y * width + state.dungeon.playerPos.x;
  const goalIdx = enc.pos.y * width + enc.pos.x;
  const prev = new Int32Array(width * height).fill(-1);
  const visited = new Uint8Array(width * height);
  const queue = [startIdx];
  visited[startIdx] = 1;
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    if (cur === goalIdx) break;
    const cx = cur % width;
    const cy = Math.floor(cur / width);
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      prev[nIdx] = cur;
      queue.push(nIdx);
    }
  }
  const pathIndices: number[] = [];
  let cur = goalIdx;
  while (cur !== startIdx && cur !== -1) {
    pathIndices.push(cur);
    cur = prev[cur]!;
  }
  pathIndices.reverse();
  for (const idx of pathIndices) {
    if (state.phase === 'battle') break;
    const tx = idx % width;
    const ty = Math.floor(idx / width);
    const { x, y } = state.dungeon.playerPos;
    const dir = tx > x ? 'right' : tx < x ? 'left' : ty > y ? 'down' : 'up';
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeTwoEnemyBattle(
  starterSpeciesId: string,
  extra?: Partial<CreatureInstance>,
): RunState {
  const base = enterFirstBattle(20261128, [{ speciesId: starterSpeciesId }]);
  const baseEnemy = base.battle!.enemies[0]!;
  const frontEnemy: CreatureInstance = {
    ...baseEnemy,
    uid: 'foe_front_test',
    speciesId: 'corrode_moss',
    row: 'front',
    hp: 90,
    maxHp: 90,
    shield: 0,
    statuses: [],
  };
  const backEnemy: CreatureInstance = {
    ...baseEnemy,
    uid: 'foe_back_test',
    speciesId: 'seal_ink',
    row: 'back',
    hp: 80,
    maxHp: 80,
    shield: 0,
    statuses: [],
  };
  const actor = base.party.members[0]!;
  return {
    ...base,
    party: {
      ...base.party,
      members: [{ ...actor, ...extra }],
    },
    battle: {
      ...base.battle!,
      enemies: [frontEnemy, backEnemy],
      pactTargetUid: frontEnemy.uid,
    },
  };
}

// =============================================================================
// Minimal Headless DOM Stub for UI / Modal / Cache Regression Tests
// =============================================================================

interface SpyCanvasCtx {
  readonly ctx: CanvasRenderingContext2D;
  fillRectCalls: number;
}

function createSpyCanvasCtx(): SpyCanvasCtx {
  const state = { fillRectCalls: 0 };
  const ctx = {
    font: '700 14px monospace',
    strokeStyle: '',
    fillStyle: '',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    },
    setLineDash() {},
    clearRect() {},
    fillRect() {
      state.fillRectCalls += 1;
    },
    drawImage() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    strokeText() {},
    fillText() {},
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    get fillRectCalls() {
      return state.fillRectCalls;
    },
    set fillRectCalls(v: number) {
      state.fillRectCalls = v;
    },
  };
}

class MiniNode {
  public parentNode: MiniNode | null = null;
}

class MiniElement extends MiniNode {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: MiniElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  public spyCtx: SpyCanvasCtx | null = null;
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
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public appendChild(child: MiniElement): MiniElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof MiniElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: MiniElement[]): void {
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

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchClick(target: MiniElement = this): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener({ target });
      }
    }
  }

  public blur(): void {}
  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }
  public scrollIntoView(): void {}
  public getContext(): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS') return null;
    if (this.spyCtx === null) {
      this.spyCtx = createSpyCanvasCtx();
    }
    return this.spyCtx.ctx;
  }

  public closest(selector: string): MiniElement | null {
    let cur: MiniNode | null = this;
    while (cur instanceof MiniElement) {
      if (selector === 'button[data-skip-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.skipSpeciesId) {
        return cur;
      }
      if (selector === 'button[data-filter-kind]' && cur.tagName === 'BUTTON' && cur.dataset.filterKind) {
        return cur;
      }
      if (selector === 'button[data-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.speciesId) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): MiniElement | null {
    if (selector === 'button[data-skip-species-id]') {
      return this.findAll((el) => el.tagName === 'BUTTON' && Boolean(el.dataset.skipSpeciesId))[0] ?? null;
    }
    return null;
  }

  public findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (node: MiniElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): MiniElement | null {
    return this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null;
  }
}

class MiniButtonElement extends MiniElement {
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

function installMiniDom(): {
  readonly host: MiniElement;
  readonly storage: ReturnType<typeof createMemoryStorage>;
  readonly createdCanvases: MiniElement[];
  readonly windowListeners: Array<{ type: string; listener: (event: unknown) => void }>;
  readonly rafQueue: Array<() => void>;
  readonly fakeWindow: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
  };
  readonly fakeDocument: {
    activeElement: unknown;
    body: MiniElement;
  };
  readonly restore: () => void;
} {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const storage = createMemoryStorage();
  const createdCanvases: MiniElement[] = [];
  const windowListeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  const rafQueue: Array<() => void> = [];
  const body = new MiniElement('body');
  const fakeDocument = {
    body,
    activeElement: body as unknown,
    createElement(tag: string): MiniElement {
      const el = tag.toLowerCase() === 'button' ? new MiniButtonElement() : new MiniElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  let nextRafId = 1;
  const rafMap = new Map<number, () => void>();
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    localStorage: storage,
    requestAnimationFrame(cb: () => void): number {
      const id = nextRafId++;
      rafMap.set(id, cb);
      rafQueue.push(() => {
        if (rafMap.has(id)) {
          rafMap.delete(id);
          cb();
        }
      });
      return id;
    },
    cancelAnimationFrame(id: number): void {
      rafMap.delete(id);
    },
    addEventListener(type: string, listener: (event: unknown) => void) {
      windowListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      const idx = windowListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };
  Object.defineProperty(globalThis, 'Node', { value: MiniNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: MiniElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: MiniElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: MiniButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  const host = new MiniElement('div');
  return {
    host,
    storage,
    createdCanvases,
    windowListeners,
    rafQueue,
    fakeWindow,
    fakeDocument,
    restore() {
      for (const key of DOM_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

let activeDom: ReturnType<typeof installMiniDom> | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Full-Stack Quality Audit Regression Tests (RED -> GREEN)
// =============================================================================

describe('Full-Stack Quality Audit Fixes (P0 / P1 / P2)', () => {
  // ---------------------------------------------------------------------------
  // P0-2: Back-row default routing, front-row default routing, liveAdapter
  //       back-row stack-cost evaluation, and v1.3 flat affix polarity
  // ---------------------------------------------------------------------------
  it('[P0-2] routes default back-row & front-row skills accurately, evaluates back-row stack costs, and classifies v1.3 flat affix polarity', () => {
    // 1. Default dispatch (no manual [Tab]/click) omits targetIndex for rowTarget:'back' -> echo_bell hits back enemy
    const echoBattle = makeTwoEnemyBattle('echo_eave');
    const dispatchIdx = resolveSkillDispatchTargetIndex({
      skillRowTarget: 'back',
      selectedTargetIndex: 0,
      hasManualTargetSelection: false,
    });
    expect(dispatchIdx).toBeUndefined();
    const afterEchoBell = step(
      echoBattle,
      { type: 'use_skill', skillIndex: 0, ...(dispatchIdx !== undefined ? { targetIndex: dispatchIdx } : {}) },
      CONTENT_PACK,
    );
    const echoHit = afterEchoBell.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.actorUid === echoBattle.party.members[0]!.uid,
    );
    expect(echoHit?.type === 'attack_resolved' ? echoHit.targetUid : null).toBe('foe_back_test');

    // 2. Default dispatch (targetIndex omitted) for ember_sear (rowTarget: 'front') hits front enemy
    const emberBattle = makeTwoEnemyBattle('ember_candle');
    const afterEmberSear = step(
      emberBattle,
      { type: 'use_skill', skillIndex: 1 },
      CONTENT_PACK,
    );
    const emberHit = afterEmberSear.lastEvents.find(
      (e) => e.type === 'attack_resolved' && e.actorUid === emberBattle.party.members[0]!.uid,
    );
    expect(emberHit?.type === 'attack_resolved' ? emberHit.targetUid : null).toBe('foe_front_test');

    // 3. liveAdapter: echo_snap (rowTarget: 'back', costs echo x2 on target) checks BACK enemy when no manual override is set
    const snapBattleBase = makeTwoEnemyBattle('echo_string');
    const snapBattle: RunState = {
      ...snapBattleBase,
      battle: {
        ...snapBattleBase.battle!,
        enemies: [
          { ...snapBattleBase.battle!.enemies[0]!, statuses: [] },
          {
            ...snapBattleBase.battle!.enemies[1]!,
            statuses: [{ id: 'echo', stacks: 2, duration: 3 }],
          },
        ],
      },
    };
    const snapVm = projectRunStateToViewModel(snapBattle, {
      content: CONTENT_PACK,
    });
    const echoSnapSlot = snapVm.battle?.activeSkills?.find((s) => s.id === 'echo_snap');
    expect(echoSnapSlot).toBeDefined();
    expect(echoSnapSlot?.rowTarget).toBe('back');
    expect(echoSnapSlot?.castable).toBe(true);

    // 4. liveAdapter: v1.3 flat stat affixes (affix_thick_hide: +12 hpFlat, -1 spdFlat; affix_sharp_fang: +3 atkFlat, -8 hpFlat) must be 'tradeoff'
    const affixBattle = makeTwoEnemyBattle('corrode_moss', {
      affixes: ['affix_thick_hide', 'affix_sharp_fang'],
    });
    const affixVm = projectRunStateToViewModel(affixBattle, { content: CONTENT_PACK });
    const thickHide = affixVm.party[0]?.affixes.find((a) => a.id === 'affix_thick_hide');
    const sharpFang = affixVm.party[0]?.affixes.find((a) => a.id === 'affix_sharp_fang');
    expect(thickHide?.polarity).toBe('tradeoff');
    expect(sharpFang?.polarity).toBe('tradeoff');
  });

  // ---------------------------------------------------------------------------
  // P1-1: Corrupted save validation gaps & totalSpeciesCount=0 bonus zeroing
  // ---------------------------------------------------------------------------
  it('[P1-1] rejects corrupted battle/floor/wall/totalSpeciesCount=0 saves, heals totalSpeciesCount=0 in createRun, and protects corrupted meta in resolveBootPlan', () => {
    const storage = createMemoryStorage();
    const battleState = enterFirstBattle(20261128, [{ speciesId: 'corrode_moss' }]);

    // Helper: write a mutated RunState with recomputed stateHash so only shape validation catches it
    const writeMutatedRun = (mutated: RunState): ReturnType<typeof loadRunSave> => {
      storage.map.clear();
      const saveRes = saveRunState(mutated, storage);
      if (!saveRes.ok) {
        // Bypass saveRunState guard by writing raw envelope with valid hash
        storage.setItem(
          'nightcodex.run.v1',
          JSON.stringify({
            schemaVersion: 1,
            savedAtTick: mutated.tick,
            stateHash: stateHash(mutated),
            state: mutated,
          }),
        );
      }
      return loadRunSave(storage);
    };

    // 1. Mismatched battle.encounterId (boss-floor softlock vector)
    const staleEncBattle: RunState = {
      ...battleState,
      battle: { ...battleState.battle!, encounterId: 'nonexistent_encounter' },
    };
    expect(writeMutatedRun(staleEncBattle).status).toBe('corrupted');

    // 2. Battle referencing an already-resolved encounter
    const resolvedEncBattle: RunState = {
      ...battleState,
      dungeon: {
        ...battleState.dungeon,
        encounters: battleState.dungeon.encounters.map((e) =>
          e.id === battleState.battle!.encounterId ? { ...e, resolved: true } : e,
        ),
      },
    };
    expect(writeMutatedRun(resolvedEncBattle).status).toBe('corrupted');

    // 3. Battle isBoss mismatch with encounter tier
    const bossMismatchBattle: RunState = {
      ...battleState,
      battle: { ...battleState.battle!, isBoss: !battleState.battle!.isBoss },
    };
    expect(writeMutatedRun(bossMismatchBattle).status).toBe('corrupted');

    // 4. Explore playerPos placed on a wall tile
    const exploreState = createRun(20261128, { starterParty: [{ speciesId: 'corrode_moss' }], content: CONTENT_PACK });
    const wallIdx = exploreState.dungeon.tiles.findIndex((t) => t === 'wall');
    const wallPos = {
      x: wallIdx % exploreState.dungeon.width,
      y: Math.floor(wallIdx / exploreState.dungeon.width),
    };
    const wallTrapState: RunState = {
      ...exploreState,
      dungeon: { ...exploreState.dungeon, playerPos: wallPos },
    };
    expect(writeMutatedRun(wallTrapState).status).toBe('corrupted');

    // 5. floor > maxFloors or dungeon.floorIndex !== floor
    const badFloorState: RunState = {
      ...exploreState,
      floor: exploreState.maxFloors + 1,
    };
    expect(writeMutatedRun(badFloorState).status).toBe('corrupted');
    const badDungeonFloorState: RunState = {
      ...exploreState,
      dungeon: { ...exploreState.dungeon, floorIndex: 2 },
    };
    expect(writeMutatedRun(badDungeonFloorState).status).toBe('corrupted');

    // 6. Meta save with totalSpeciesCount: 0 must be rejected as corrupted
    storage.map.clear();
    const zeroMetaPayload = {
      schemaVersion: 1 as const,
      codex: {
        entries: {
          corrode_moss: {
            speciesId: 'corrode_moss',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 0,
        globalBonusBp: 0,
      },
      unlockedRelicIds: [] as string[],
      bestFloor: 1,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    saveMetaProgress(zeroMetaPayload, storage);
    storage.setItem('nightcodex.meta.v1', JSON.stringify(zeroMetaPayload));
    expect(loadMetaSave(storage).status).toBe('corrupted');

    // 7. resolveBootPlan must return persistMeta: false when metaResult.status === 'corrupted'
    const plan = resolveBootPlan(
      { explicitSeed: null, explicitFloors: null, forceResume: false, freshMeta: false },
      { status: 'corrupted', reason: 'invalid_json' },
      { status: 'empty', reason: 'not_found' },
      { defaultSeed: 20261128, defaultFloors: 5 },
    );
    expect(plan.persistMeta).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // P1-2: Hidden-stage 60 FPS GPU upload pause, O(1) Codex reopen, rAF resize
  // ---------------------------------------------------------------------------
  it('[P1-2] pauses hidden VFX redraws under Codex/Settlement, preserves Codex DOM on unchanged reopen, and skips no-op minimap redraws', () => {
    // 1. shouldIdleRedrawStage must NOT burn 60 FPS GPU uploads when Codex or Settlement covers stage
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: true,
        codexOpen: true,
        settlementOpen: false,
        reducedMotion: false,
        frameAccumSec: 1.0,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: true,
        codexOpen: false,
        settlementOpen: true,
        reducedMotion: false,
        frameAccumSec: 1.0,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);

    // 2. Re-opening unchanged Codex must preserve card DOM nodes without rebuilding 72+ canvases
    activeDom = installMiniDom();
    const previewVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement);
    codex.open(previewVm.codex);
    const firstCardBefore = activeDom.host.findByClass('nc-codex-card');
    const canvasCountAfterFirstOpen = activeDom.createdCanvases.length;
    expect(firstCardBefore).not.toBeNull();
    codex.close();
    codex.open(previewVm.codex);
    const firstCardAfter = activeDom.host.findByClass('nc-codex-card');
    expect(firstCardAfter).toBe(firstCardBefore);
    expect(activeDom.createdCanvases.length).toBe(canvasCountAfterFirstOpen);
    codex.destroy();

    // 3. HUD resize with unchanged breakpoint/dpr must NOT trigger redundant minimap redraws;
    //    breakpoint change must coalesce via rAF and NOT double-draw on the next update().
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    hud.update(previewVm, { isPreview: false });
    const mmCanvas = activeDom.host.findByClass('nc-minimap-canvas');
    expect(mmCanvas?.spyCtx).not.toBeNull();
    mmCanvas!.spyCtx!.fillRectCalls = 0;

    // Identical resize (still 1280x720@1x -> 164x126) => 0 redraws
    const resizeListeners = activeDom.windowListeners
      .filter((l) => l.type === 'resize')
      .map((l) => l.listener);
    for (const fn of resizeListeners) fn({});
    for (const cb of activeDom.rafQueue.splice(0)) cb();
    expect(mmCanvas!.spyCtx!.fillRectCalls).toBe(0);

    // Breakpoint change to 1920x1080 fired 5 times in a burst => coalesced to 1 redraw, and next hud.update does 0 extra redraws
    activeDom.fakeWindow.innerWidth = 1920;
    activeDom.fakeWindow.innerHeight = 1080;
    for (let i = 0; i < 5; i += 1) {
      for (const fn of resizeListeners) fn({});
    }
    expect(activeDom.rafQueue.length).toBe(1);
    for (const cb of activeDom.rafQueue.splice(0)) cb();
    const drawsAfterResize = mmCanvas!.spyCtx!.fillRectCalls;
    expect(drawsAfterResize).toBeGreaterThan(0);
    mmCanvas!.spyCtx!.fillRectCalls = 0;
    hud.update(previewVm, { isPreview: false });
    expect(mmCanvas!.spyCtx!.fillRectCalls).toBe(0);
    hud.destroy();
  });

  // ---------------------------------------------------------------------------
  // P1-3: Module-level render cache disposal & bounded VFX queues
  // ---------------------------------------------------------------------------
  it('[P1-3] disposes module-level tile/creature offscreen caches and strictly bounds VFX callout/effect/shake queues', async () => {
    activeDom = installMiniDom();
    const tilesMod = await import('../src/render/tiles');
    const creaturesMod = await import('../src/render/creatures');
    expect(typeof (tilesMod as { disposeTileCaches?: unknown }).disposeTileCaches).toBe('function');
    expect(typeof (creaturesMod as { disposeCreatureCaches?: unknown }).disposeCreatureCaches).toBe('function');

    // Warm caches by drawing dungeon viewport & flashed creature
    const spy = createSpyCanvasCtx();
    const vm = createPreviewViewModelSource('dungeon').getSnapshot();
    drawDungeonViewport(spy.ctx, vm.dungeon, 1280, 720, 0.2);
    drawCreature(
      spy.ctx,
      { speciesId: 'corrode_moss', clan: 'corrode', element: 'wood', affixes: [], hitFlash: 1 },
      100,
      100,
      96,
      0,
    );
    const cachedCanvases = activeDom.createdCanvases.filter((c) => c.width > 0 && c.height > 0);
    expect(cachedCanvases.length).toBeGreaterThan(0);

    (tilesMod as { disposeTileCaches: () => void }).disposeTileCaches();
    (creaturesMod as { disposeCreatureCaches: () => void }).disposeCreatureCaches();
    // Every module-cached offscreen canvas must be released (width=0, height=0)
    for (const c of cachedCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // VFX burst stress: 120 rapid events without update() must stay strictly bounded & fast
    const vfx = new BattleVfxDirector();
    const startMs = performance.now();
    for (let i = 0; i < 120; i += 1) {
      vfx.trigger({
        id: `burst_${i}`,
        kind: i % 3 === 0 ? 'crit' : 'hit',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 15 + (i % 7),
        effectiveness: 'advantage',
        label: `伤害 ${15 + i}`,
      });
    }
    const elapsedMs = performance.now() - startMs;
    expect(elapsedMs).toBeLessThan(150);
    expect(vfx.getActiveEffectCount()).toBeLessThanOrEqual(48);
    // Verify callouts & stageEffects internal caps via rendered draw + active effect count
    const vfxAny = vfx as unknown as {
      callouts: unknown[];
      stageEffects: unknown[];
      shakes: unknown[];
    };
    expect(vfxAny.callouts.length).toBeLessThanOrEqual(16);
    expect(vfxAny.stageEffects.length).toBeLessThanOrEqual(24);
    expect(vfxAny.shakes.length).toBeLessThanOrEqual(4);
  });

  // ---------------------------------------------------------------------------
  // P1-4: Modal Spacebar button activation & settlement HUD callback guards
  // ---------------------------------------------------------------------------
  it('[P1-4] allows Spacebar button activation inside Codex/Settlement dialogs and guards ExploreScene HUD actions when Settlement is open', async () => {
    const helpers = await import('../src/scenes/sceneHelpers');
    const shouldPrevent = (
      helpers as {
        shouldPreventStageKeyDefault?: (
          code: string,
          ctx: { codexOpen: boolean; settlementOpen: boolean; isInteractiveTarget: boolean },
        ) => boolean;
      }
    ).shouldPreventStageKeyDefault;
    expect(typeof shouldPrevent).toBe('function');
    // Space on focused dialog button MUST NOT preventDefault (so native button click fires!)
    expect(
      shouldPrevent!('Space', { codexOpen: true, settlementOpen: false, isInteractiveTarget: true }),
    ).toBe(false);
    expect(
      shouldPrevent!('Space', { codexOpen: false, settlementOpen: true, isInteractiveTarget: true }),
    ).toBe(false);
    // Space on non-interactive canvas/backdrop still prevents page scroll
    expect(
      shouldPrevent!('Space', { codexOpen: true, settlementOpen: false, isInteractiveTarget: false }),
    ).toBe(true);
    expect(
      shouldPrevent!('Space', { codexOpen: false, settlementOpen: false, isInteractiveTarget: false }),
    ).toBe(true);

    // ExploreScene must guard HUD battle actions against settlementOverlay?.isOpen() and call cache disposers on teardown
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(sceneSrc).toContain('shouldPreventStageKeyDefault');
    expect(sceneSrc).toContain('disposeTileCaches()');
    expect(sceneSrc).toContain('disposeCreatureCaches()');
    const onUseSkillBlock = sceneSrc.slice(
      sceneSrc.indexOf('onUseSkill:'),
      sceneSrc.indexOf('onManualSave:'),
    );
    expect(onUseSkillBlock).toContain('settlementOverlay?.isOpen()');
  });

  // ---------------------------------------------------------------------------
  // P2-1 & P2-2: UI/Sim desync (party_defeated, hp_pct relic cost, flee delta)
  //              & Codex skip-list storage isolation + focus recovery
  // ---------------------------------------------------------------------------
  it('[P2-1 & P2-2] localizes party_defeated, syncs relic hp_pct castability & flee hostility delta, isolates Codex skip storage, and retains modal focus on un-skip', () => {
    // 1. party_defeated localized to Chinese (never raw English key)
    const run = createRun(20261128, { starterParty: [{ speciesId: 'ember_candle' }], content: CONTENT_PACK });
    const defeatedRun: RunState = {
      ...run,
      phase: 'gameover',
      stats: { ...run.stats, deathCause: 'party_defeated' },
    };
    const defeatedVm = projectRunStateToViewModel(defeatedRun, { content: CONTENT_PACK });
    expect(defeatedVm.settlement?.deathCauseName).toBe('全队力竭');

    // 2. relic_blood_wick_bowl (modify_self_hp_cost_bp: -5500) lowers ember_sear cost from 8 HP -> 4 HP so hp=8 IS castable in both sim & HUD
    const makeTestRelic = (id: string) => ({
      id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });
    const wickBattleBase = makeTwoEnemyBattle('ember_candle', { hp: 8, maxHp: 82 });
    const wickBattle: RunState = {
      ...wickBattleBase,
      relics: [makeTestRelic('relic_blood_wick_bowl')],
    };
    const wickVm = projectRunStateToViewModel(wickBattle, { content: CONTENT_PACK });
    const searSlot = wickVm.battle?.activeSkills?.find((s) => s.id === 'ember_sear');
    expect(searSlot?.castable).toBe(true);
    const wickStep = step(wickBattle, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(wickStep.lastEvents.some((e) => e.type === 'action_ignored')).toBe(false);

    // 3. relic_night_lantern (modify_evade_cost_bp: -5000) lowers flee hostility delta from 10 -> 5 in BattleView & HUD
    //    and relic_oath_snare (downside modify_evade_cost_bp: +10000) raises it from 10 -> 20
    const lanternBattle: RunState = {
      ...wickBattleBase,
      relics: [makeTestRelic('relic_night_lantern')],
    };
    const lanternVm = projectRunStateToViewModel(lanternBattle, { content: CONTENT_PACK });
    expect(lanternVm.battle?.fleeHostilityDelta).toBe(5);

    const snareBattle: RunState = {
      ...wickBattleBase,
      relics: [makeTestRelic('relic_oath_snare')],
    };
    const snareVm = projectRunStateToViewModel(snareBattle, { content: CONTENT_PACK });
    expect(snareVm.battle?.fleeHostilityDelta).toBe(20);
    const afterSnareFlee = step(snareBattle, { type: 'flee' }, CONTENT_PACK);
    expect(afterSnareFlee.floorHostility - snareBattle.floorHostility).toBe(20);

    activeDom = installMiniDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });
    // Single living foe so flee button shows full "(+X敌意)" text
    const singleFoeBattleVm = {
      ...lanternVm,
      battle: lanternVm.battle
        ? {
            ...lanternVm.battle,
            foes: lanternVm.battle.foes.slice(0, 1),
            livingFoeCount: 1,
          }
        : null,
    };
    hud.update(singleFoeBattleVm, { isPreview: false });
    const fleeBtn = activeDom.host.findAll(
      (el) => el.tagName === 'BUTTON' && el.textContent.includes('[F]'),
    )[0];
    expect(fleeBtn?.textContent).toContain('+5敌意');
    expect(fleeBtn?.title).toContain('+5');
    hud.destroy();

    // 4. Codex skip-list must NOT pollute localStorage when persistSkipState: false, and un-skipping last skipped species keeps focus inside modal
    const previewVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const codexModal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    codexModal.open(previewVm.codex);
    // Select first unbound species
    const unboundEntry = previewVm.codex.entries.find((e) => e.boundCount === 0);
    expect(unboundEntry).toBeDefined();
    const grid =
      activeDom.host.findByClass('nc-codex-sections') ??
      activeDom.host.findByClass('nc-codex-grid')!;
    const unboundCard = grid.findAll((el) => el.dataset.speciesId === unboundEntry!.speciesId)[0]!;
    grid.dispatchClick(unboundCard);

    // Click skip button
    const detail = activeDom.host.findByClass('nc-codex-detail-pane')!;
    const skipBtn = detail.querySelector('button[data-skip-species-id]')!;
    expect(skipBtn).not.toBeNull();
    detail.dispatchClick(skipBtn);
    // localStorage MUST remain untouched in isolated/preview mode!
    expect(activeDom.storage.getItem('nightcodex.codex_skip.v1')).toBeNull();

    // Switch filter to 'skipped'
    const filterBar = activeDom.host.findByClass('nc-codex-filters')!;
    const skippedFilterBtn = filterBar.findAll(
      (el) => el.dataset.filterKind === 'status' && el.dataset.filterValue === 'skipped',
    )[0]!;
    filterBar.dispatchClick(skippedFilterBtn);

    // Un-skip the sole skipped species -> modal focus MUST stay inside modal (not dropped to body)
    activeDom.fakeDocument.activeElement = activeDom.fakeDocument.body;
    const unskipBtn = detail.querySelector('button[data-skip-species-id]')!;
    expect(unskipBtn).not.toBeNull();
    detail.dispatchClick(unskipBtn);
    const modalEl = activeDom.host.findByClass('nc-codex-modal')!;
    expect(modalEl.contains(activeDom.fakeDocument.activeElement)).toBe(true);
    codexModal.destroy();
  });

  // ---------------------------------------------------------------------------
  // Round-2 Audit [P1]: Reject unimplemented phase:'reward' resumable saves
  // ---------------------------------------------------------------------------
  it('[R2-P1] rejects unimplemented phase:"reward" in isResumablePhase, saveRunState, and loadRunSave', () => {
    expect(isResumablePhase('explore')).toBe(true);
    expect(isResumablePhase('battle')).toBe(true);
    expect(isResumablePhase('reward')).toBe(false);

    const storage = createMemoryStorage();
    const exploreRun = createRun(20261128, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const rewardRun: RunState = {
      ...exploreRun,
      phase: 'reward',
      battle: null,
    };
    expect(saveRunState(rewardRun, storage).ok).toBe(false);

    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAtTick: rewardRun.tick,
        stateHash: stateHash(rewardRun),
        state: rewardRun,
      }),
    );
    expect(loadRunSave(storage).status).toBe('corrupted');
  });

  // ---------------------------------------------------------------------------
  // Round-2 Audit [P2]: Empty/all-dead party in battle -> gameover + chained on_enter
  // ---------------------------------------------------------------------------
  it('[R2-P2] transitions empty/all-dead battle party to gameover on battle inputs and chains on_enter passive on dead-active switch counter KO', () => {
    const battleBase = makeTwoEnemyBattle('echo_eave');

    // 1. Empty party in battle must transition cleanly to gameover on use_skill, attempt_pact, and switch_active
    const emptyPartyBattle: RunState = {
      ...battleBase,
      party: { ...battleBase.party, members: [], activeIndex: 0 },
    };
    for (const input of [
      { type: 'use_skill', skillIndex: 0 } as const,
      { type: 'attempt_pact' } as const,
      { type: 'switch_active', memberIndex: 0 } as const,
    ]) {
      const res = step(emptyPartyBattle, input, CONTENT_PACK);
      expect(res.phase).toBe('gameover');
      expect(res.battle).toBeNull();
      expect(res.stats.deathCause).toBe('party_defeated');
      expect(res.lastEvents).toContainEqual({ type: 'phase_changed', from: 'battle', to: 'gameover' });
    }

    // 2. All-dead party in battle must also transition to gameover instead of wedging
    const allDeadBattle: RunState = {
      ...battleBase,
      party: {
        ...battleBase.party,
        members: battleBase.party.members.map((m) => ({ ...m, hp: 0 })),
        activeIndex: 0,
      },
    };
    const afterDeadSkill = step(allDeadBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterDeadSkill.phase).toBe('gameover');
    expect(afterDeadSkill.battle).toBeNull();
    expect(afterDeadSkill.stats.deathCause).toBe('party_defeated');

    // 3. Dead-active battle switch: slot 1's on_enter triggers enemy on_hit_taken counter that KOs slot 1 ->
    //    auto-promoted slot 2 MUST ALSO trigger its on_enter passive!
    const customPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: 'test_enter_poke',
          name: '入场轻刺',
          description: '测试用入场轻刺',
          element: 'metal' as const,
          clan: 'echo' as const,
          trigger: 'on_enter' as const,
          target: 'enemy_active' as const,
          effect: 'damage' as const,
          power: 50,
          basePower: 5,
          cost: { type: 'none' as const, amount: 0 },
          effects: [{ kind: 'damage' as const, power: 5 }],
        },
        {
          id: 'test_enter_shield',
          name: '入场凝甲',
          description: '测试用入场凝甲',
          element: 'earth' as const,
          clan: 'seal' as const,
          trigger: 'on_enter' as const,
          target: 'self' as const,
          effect: 'shield' as const,
          power: 20,
          basePower: 20,
          cost: { type: 'none' as const, amount: 0 },
          effects: [{ kind: 'shield' as const, power: 20 }],
        },
        {
          id: 'test_lethal_thorns',
          name: '反刺反震',
          description: '测试用受击反震',
          element: 'wood' as const,
          clan: 'corrode' as const,
          trigger: 'on_hit' as const,
          target: 'enemy_active' as const,
          effect: 'damage' as const,
          power: 300,
          basePower: 40,
          cost: { type: 'none' as const, amount: 0 },
          effects: [{ kind: 'damage' as const, power: 40 }],
        },
      ],
    };
    const baseAlly = battleBase.party.members[0]!;
    const deadLead: CreatureInstance = { ...baseAlly, uid: 'ally_0', hp: 0, row: 'front' };
    const fragileEntry: CreatureInstance = {
      ...baseAlly,
      uid: 'ally_1',
      hp: 1,
      maxHp: 50,
      shield: 0,
      row: 'back',
      skillIds: ['echo_bell', 'test_enter_poke'],
    };
    const benchShielder: CreatureInstance = {
      ...baseAlly,
      uid: 'ally_2',
      hp: 60,
      maxHp: 60,
      shield: 0,
      row: 'back',
      skillIds: ['seal_etch', 'test_enter_shield'],
    };
    const thornyEnemy: CreatureInstance = {
      ...battleBase.battle!.enemies[0]!,
      uid: 'foe_thorns',
      hp: 90,
      maxHp: 90,
      shield: 0,
      row: 'front',
      skillIds: ['corrode_spore', 'test_lethal_thorns'],
    };
    const chainBattle: RunState = {
      ...battleBase,
      party: {
        ...battleBase.party,
        members: [deadLead, fragileEntry, benchShielder],
        activeIndex: 0,
      },
      battle: {
        ...battleBase.battle!,
        enemies: [thornyEnemy],
        pactTargetUid: thornyEnemy.uid,
      },
    };
    const afterChain = step(chainBattle, { type: 'switch_active', memberIndex: 1 }, customPack);
    expect(afterChain.phase).toBe('battle');
    expect(afterChain.party.members[1]?.hp).toBe(0);
    expect(afterChain.party.activeIndex).toBe(2);
    // Slot 2's on_enter passive MUST have fired, granting it 20 shield!
    expect(afterChain.party.members[2]?.shield).toBeGreaterThanOrEqual(20);
  });

  // ---------------------------------------------------------------------------
  // Round-2 Playtest Visual Fix: Keep minimap hidden during battle outro
  // ---------------------------------------------------------------------------
  it('[R2-Playtest] keeps top-right minimap hidden while inBattleOutro is true and shows it cleanly once outro ends', () => {
    activeDom = installMiniDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const exploreVm = createPreviewViewModelSource('dungeon').getSnapshot();

    // During battle outro, vm.phase is already 'explore' while canvas still plays battle outro -> minimap MUST stay hidden
    hud.update(exploreVm, { isPreview: false, inBattleOutro: true });
    const minimapPanel = activeDom.host.findByClass('nc-minimap-panel');
    expect(minimapPanel?.hidden).toBe(true);

    // Once battle outro completes (inBattleOutro: false), minimap re-appears and renders cleanly
    hud.update(exploreVm, { isPreview: false, inBattleOutro: false });
    expect(minimapPanel?.hidden).toBe(false);
    hud.destroy();
  });

  // ---------------------------------------------------------------------------
  // Round-3 Audit [P1-1]: Cross-run discoveredAffixes canonical order & stateHash commutativity
  // ---------------------------------------------------------------------------
  it('[R3-P1-1] canonicalizes discoveredAffixes in mergeMetaFromRun and cloneCodexWithStarters so cross-run merge order preserves identical stateHash', () => {
    const baseRun = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const runWithStone: RunState = {
      ...baseRun,
      codex: {
        ...baseRun.codex,
        entries: {
          ...baseRun.codex.entries,
          corrode_salt: {
            speciesId: 'corrode_salt',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: ['affix_stone_shell'],
          },
        },
        pactedSpeciesCount: 2,
        globalBonusBp: Math.floor((2 * 1000) / baseRun.codex.totalSpeciesCount),
      },
    };
    const runWithAmber: RunState = {
      ...baseRun,
      codex: {
        ...baseRun.codex,
        entries: {
          ...baseRun.codex.entries,
          corrode_salt: {
            speciesId: 'corrode_salt',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: ['affix_amber_core'],
          },
        },
        pactedSpeciesCount: 2,
        globalBonusBp: Math.floor((2 * 1000) / baseRun.codex.totalSpeciesCount),
      },
    };

    const metaAB = mergeMetaFromRun(mergeMetaFromRun(null, runWithStone), runWithAmber);
    const metaBA = mergeMetaFromRun(mergeMetaFromRun(null, runWithAmber), runWithStone);

    expect(metaAB.codex.entries['corrode_salt']?.discoveredAffixes).toEqual([
      'affix_amber_core',
      'affix_stone_shell',
    ]);
    expect(metaBA.codex.entries['corrode_salt']?.discoveredAffixes).toEqual([
      'affix_amber_core',
      'affix_stone_shell',
    ]);
    expect(hasCodexChanged(metaAB.codex, metaBA.codex)).toBe(false);

    // Even if a caller injects unsorted non-starter discoveredAffixes into createRun(), cloneCodexWithStarters must canonicalize them.
    const unsortedCodex = {
      ...metaAB.codex,
      entries: {
        ...metaAB.codex.entries,
        corrode_salt: {
          ...metaAB.codex.entries['corrode_salt']!,
          discoveredAffixes: ['affix_stone_shell', 'affix_amber_core'],
        },
      },
    };
    const runAB = createRun(9901, {
      starterParty: [{ speciesId: 'echo_eave' }],
      codex: metaAB.codex,
      content: CONTENT_PACK,
    });
    const runFromUnsorted = createRun(9901, {
      starterParty: [{ speciesId: 'echo_eave' }],
      codex: unsortedCodex,
      content: CONTENT_PACK,
    });
    expect(runFromUnsorted.codex.entries['corrode_salt']?.discoveredAffixes).toEqual([
      'affix_amber_core',
      'affix_stone_shell',
    ]);
    expect(stateHash(runFromUnsorted)).toBe(stateHash(runAB));
  });

  // ---------------------------------------------------------------------------
  // Round-3 Audit [P1-2]: Reject pactedSpeciesCount > totalSpeciesCount & dirty/unsafe ID arrays
  // ---------------------------------------------------------------------------
  it('[R3-P1-2] rejects corrupted meta/run saves with pactedSpeciesCount > totalSpeciesCount, pacted unseen species, or empty/unsafe/duplicate IDs', () => {
    const storage = createMemoryStorage();
    const makeCleanMeta = (overrides: Record<string, unknown> = {}) => ({
      schemaVersion: 1,
      savedAt: 1000,
      unlockedRelicIds: ['relic_bronze_ruler'],
      bestFloor: 1,
      runsCompleted: 0,
      runsAttempted: 1,
      codex: {
        entries: {
          echo_eave: {
            speciesId: 'echo_eave',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: ['affix_stone_shell'],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 24,
        globalBonusBp: Math.floor((1 * 1000) / 24),
      },
      ...overrides,
    });

    // Baseline sanity check: clean meta loads ok
    storage.setItem('nightcodex.meta.v1', JSON.stringify(makeCleanMeta()));
    expect(loadMetaSave(storage).status).toBe('ok');

    // 1. Isolated: pactedSpeciesCount (2) > totalSpeciesCount (1) +10% stat exploit
    storage.setItem(
      'nightcodex.meta.v1',
      JSON.stringify(
        makeCleanMeta({
          codex: {
            entries: {
              echo_eave: { speciesId: 'echo_eave', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
              corrode_moss: { speciesId: 'corrode_moss', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
            },
            pactedSpeciesCount: 2,
            totalSpeciesCount: 1,
            globalBonusBp: 1000,
          },
        }),
      ),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 2. Isolated: pactedCount > 0 with seenCount === 0 (totalSpeciesCount valid)
    storage.setItem(
      'nightcodex.meta.v1',
      JSON.stringify(
        makeCleanMeta({
          codex: {
            entries: {
              echo_eave: { speciesId: 'echo_eave', seenCount: 0, pactedCount: 1, discoveredAffixes: [] },
            },
            pactedSpeciesCount: 1,
            totalSpeciesCount: 24,
            globalBonusBp: Math.floor((1 * 1000) / 24),
          },
        }),
      ),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // 3. Isolated: empty, unsafe, or duplicate discoveredAffixes (everything else valid)
    for (const badAffixes of [[''], ['__proto__'], ['dup', 'dup']]) {
      storage.setItem(
        'nightcodex.meta.v1',
        JSON.stringify(
          makeCleanMeta({
            codex: {
              entries: {
                echo_eave: {
                  speciesId: 'echo_eave',
                  seenCount: 1,
                  pactedCount: 1,
                  discoveredAffixes: badAffixes,
                },
              },
              pactedSpeciesCount: 1,
              totalSpeciesCount: 24,
              globalBonusBp: Math.floor((1 * 1000) / 24),
            },
          }),
        ),
      );
      expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });
    }

    // 4. Isolated: empty, unsafe, or duplicate unlockedRelicIds (codex completely valid)
    for (const badRelics of [[''], ['__proto__'], ['relic_a', 'relic_a']]) {
      storage.setItem('nightcodex.meta.v1', JSON.stringify(makeCleanMeta({ unlockedRelicIds: badRelics })));
      expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });
    }

    // 5. Isolated: creature duplicate/unsafe affixes AND empty/unsafe skillIds in run save
    const baseRun = createRun(7711, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const badAffixRun: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: [
          {
            ...baseRun.party.members[0]!,
            affixes: ['affix_stone_shell', 'affix_stone_shell'],
          },
        ],
      },
    };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(badAffixRun),
        state: badAffixRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    const badSkillRun: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: [
          {
            ...baseRun.party.members[0]!,
            skillIds: [''],
          },
        ],
      },
    };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(badSkillRun),
        state: badSkillRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  // ---------------------------------------------------------------------------
  // Round-3 Audit [P1-3]: Raw payload size cap before JSON.parse & bounded dungeon dimensions
  // ---------------------------------------------------------------------------
  it('[R3-P1-3] rejects oversized raw meta/run save payloads before JSON.parse and rejects unbounded dungeon dimensions', () => {
    const storage = createMemoryStorage();

    // 1. Oversized meta payload (> 256 KB) rejected as corrupted without clearing meta slot
    const giantMeta = '{"x":"' + 'a'.repeat(300_000) + '"}';
    storage.setItem('nightcodex.meta.v1', giantMeta);
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'oversized_payload' });
    expect(storage.map.has('nightcodex.meta.v1')).toBe(true);

    // 2. Oversized run payload (> 1 MB) rejected as corrupted and cleared cleanly
    const giantRun = '{"x":"' + 'a'.repeat(1_100_000) + '"}';
    storage.setItem('nightcodex.run.v1', giantRun);
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'oversized_payload' });
    expect(storage.map.has('nightcodex.run.v1')).toBe(false);

    // 3. Unbounded dungeon dimensions (e.g. 150x150 = 22500 tiles) rejected even if shape matches
    const baseRun = createRun(8811, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const bigDim = 150;
    const hugeDungeonRun: RunState = {
      ...baseRun,
      dungeon: {
        ...baseRun.dungeon,
        width: bigDim,
        height: bigDim,
        tiles: Array.from({ length: bigDim * bigDim }, () => 'floor' as const),
        visible: Array.from({ length: bigDim * bigDim }, () => false),
        explored: Array.from({ length: bigDim * bigDim }, () => false),
      },
    };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(hugeDungeonRun),
        state: hugeDungeonRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
  });

  // ---------------------------------------------------------------------------
  // Round-3 Audit [P2-1]: Verify hash before terminal_phase & reject phase:"reward" / negative seed / non-player awaitingAction
  // ---------------------------------------------------------------------------
  it('[R3-P2-1] rejects hash-tampered terminal saves, valid-savedAt phase:"reward" saves, negative seeds, and non-player awaitingAction', () => {
    const storage = createMemoryStorage();
    const baseRun = createRun(5544, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    // 1. phase:"reward" with valid savedAt AND valid stateHash MUST be corrupted (not silently terminal_phase!)
    const rewardRun: RunState = { ...baseRun, phase: 'reward', battle: null };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(rewardRun),
        state: rewardRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 2. Hash-tampered victory save MUST report state_hash_mismatch (not silently terminal_phase!)
    const victoryRun: RunState = { ...baseRun, phase: 'victory', battle: null };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: 'bogus_hash',
        state: victoryRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'state_hash_mismatch' });

    // 3. Negative seed rejected
    const negSeedRun: RunState = { ...baseRun, seed: -7 };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(negSeedRun),
        state: negSeedRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 4. Non-player awaitingAction ('enemy' / 'resolved') with valid stateHash rejected
    const liveBattle = enterFirstBattle(5544, [{ speciesId: 'echo_eave' }]);
    for (const badAwaiting of ['enemy', 'resolved'] as const) {
      const badBattleRun: RunState = {
        ...liveBattle,
        battle: { ...liveBattle.battle!, awaitingAction: badAwaiting },
      };
      storage.setItem(
        'nightcodex.run.v1',
        JSON.stringify({
          schemaVersion: 1,
          savedAt: 1000,
          stateHash: stateHash(badBattleRun),
          state: badBattleRun,
        }),
      );
      expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    }
  });

  // ---------------------------------------------------------------------------
  // Round-3 Audit [R3-48-Heal]: Heal stale totalSpeciesCount: 48 & legacy smaller totals cleanly
  // ---------------------------------------------------------------------------
  it('[R3-48-Heal] auto-heals stale totalSpeciesCount:48 and scales smaller legacy totals to CONTENT_PACK.species.length while checking payload cap before trim', () => {
    const storage = createMemoryStorage();

    // 1. Stale meta save carrying legacy totalSpeciesCount: 48 (5/48) must heal to CONTENT_PACK.species.length (24)
    const fiveSpecies = CONTENT_PACK.species.slice(0, 5);
    const staleEntries: Record<
      string,
      { speciesId: string; seenCount: number; pactedCount: number; discoveredAffixes: readonly string[] }
    > = {};
    for (const sp of fiveSpecies) {
      staleEntries[sp.id] = { speciesId: sp.id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    const staleMeta = {
      codex: {
        entries: staleEntries,
        pactedSpeciesCount: 5,
        totalSpeciesCount: 48,
        globalBonusBp: Math.floor((5 * 1000) / 48),
      },
      unlockedRelicIds: [] as string[],
      bestFloor: 2,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    const staleMetaPayload = {
      schemaVersion: 1 as const,
      savedAt: 1000,
      ...staleMeta,
    };
    const healedBoot = resolveBootPlan(
      { explicitSeed: null, explicitFloors: null, forceResume: false, freshMeta: false },
      { status: 'ok', data: staleMetaPayload },
      { status: 'empty', reason: 'not_found' },
      {
        defaultSeed: 20261129,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      },
    );
    expect(healedBoot.initialCodex?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    const healedRun = createRun(20261129, {
      starterParty: [{ speciesId: fiveSpecies[0]!.id }],
      codex: healedBoot.initialCodex,
      content: CONTENT_PACK,
    });
    expect(healedRun.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(healedRun.codex.globalBonusBp).toBe(
      Math.floor((5 * 1000) / CONTENT_PACK.species.length),
    );
    const mergedHealedMeta = mergeMetaFromRun(staleMeta, healedRun);
    expect(mergedHealedMeta.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(mergedHealedMeta.codex.globalBonusBp).toBe(
      Math.floor((5 * 1000) / CONTENT_PACK.species.length),
    );

    // 2. Legacy 19/19 meta save upgraded onto 24-species CONTENT_PACK with a 20th starter must NOT fail loadRunSave!
    const legacy19 = CONTENT_PACK.species.slice(0, 19);
    const entries19: Record<
      string,
      { speciesId: string; seenCount: number; pactedCount: number; discoveredAffixes: readonly string[] }
    > = {};
    for (const sp of legacy19) {
      entries19[sp.id] = { speciesId: sp.id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    const upgradedRun = createRun(20261129, {
      starterParty: [{ speciesId: CONTENT_PACK.species[19]!.id }],
      codex: {
        entries: entries19,
        pactedSpeciesCount: 19,
        totalSpeciesCount: 19,
        globalBonusBp: 1000,
      },
      content: CONTENT_PACK,
    });
    expect(upgradedRun.codex.pactedSpeciesCount).toBe(20);
    expect(upgradedRun.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(saveRunState(upgradedRun, storage).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    // 3. Oversized whitespace-only payload must trigger oversized_payload before trim()
    storage.setItem('nightcodex.meta.v1', ' '.repeat(300_000));
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'oversized_payload' });

    // 4. mergeMetaFromRun must sanitize non-integer / Infinity totalSpeciesCount in prev !== undefined branch
    const spoofedInfRun: RunState = {
      ...healedRun,
      codex: { ...healedRun.codex, totalSpeciesCount: Number.POSITIVE_INFINITY },
    };
    const mergedFromInf = mergeMetaFromRun(mergedHealedMeta, spoofedInfRun);
    expect(mergedFromInf.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    const spoofedFloatRun: RunState = {
      ...healedRun,
      codex: { ...healedRun.codex, totalSpeciesCount: 24.5 },
    };
    const mergedFromFloat = mergeMetaFromRun(mergedHealedMeta, spoofedFloatRun);
    expect(mergedFromFloat.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
  });

  // ---------------------------------------------------------------------------
  // Round-4 Deep Audit [R4-P1-1]: Resumed stale-48 healing, [R] restart healing, and meta merge protection
  // ---------------------------------------------------------------------------
  it('[R4-P1-1] heals stale totalSpeciesCount:48 on resumed runs, across [R] restart with CONTENT_PACK, and protects mergeMetaFromRun against stale-48 regression', () => {
    const storage = createMemoryStorage();
    const baseRun = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const stale48Codex = {
      ...baseRun.codex,
      totalSpeciesCount: 48,
      globalBonusBp: Math.floor((3 * 1000) / 48),
    };
    const staleRun: RunState = { ...baseRun, codex: stale48Codex };
    expect(saveRunState(staleRun, storage, () => 1000).ok).toBe(true);
    expect(
      saveMetaProgress(
        {
          codex: stale48Codex,
          unlockedRelicIds: [],
          bestFloor: 1,
          runsCompleted: 0,
          runsAttempted: 1,
        },
        storage,
        () => 1000,
      ).ok,
    ).toBe(true);

    // 1. Default resume AND ?resume=1 must both heal resumedState.codex.totalSpeciesCount 48 -> 24
    const planDefault = resolveBootPlan(
      { explicitSeed: null, explicitFloors: null, forceResume: false, freshMeta: false },
      loadMetaSave(storage),
      loadRunSave(storage),
      {
        defaultSeed: 20261128,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      },
    );
    expect(planDefault.mode).toBe('resume');
    expect(planDefault.resumedState?.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(planDefault.resumedState?.codex.globalBonusBp).toBe(
      Math.floor((3 * 1000) / CONTENT_PACK.species.length),
    );

    const planForce = resolveBootPlan(
      { explicitSeed: null, explicitFloors: null, forceResume: true, freshMeta: false },
      loadMetaSave(storage),
      loadRunSave(storage),
      {
        defaultSeed: 20261128,
        defaultFloors: 5,
        authoritativeTotalSpecies: CONTENT_PACK.species.length,
      },
    );
    expect(planForce.resumedState?.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);

    // 2. Direct [R] restart on a stale-48 run with CONTENT_PACK heals totalSpeciesCount to 24
    const restarted = step(staleRun, { type: 'restart', seed: 7777 }, CONTENT_PACK);
    expect(restarted.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(restarted.codex.globalBonusBp).toBe(
      Math.floor((3 * 1000) / CONTENT_PACK.species.length),
    );

    // 3. mergeMetaFromRun with authoritativeTotalSpecies never lets a stale-48 run regress healed 24-species meta
    const healedMeta24 = mergeMetaFromRun(null, baseRun);
    expect(healedMeta24.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    const mergedSafe = mergeMetaFromRun(healedMeta24, staleRun, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(mergedSafe.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(mergedSafe.codex.globalBonusBp).toBe(
      Math.floor((3 * 1000) / CONTENT_PACK.species.length),
    );
  });

  // ---------------------------------------------------------------------------
  // Round-4 Deep Audit [R4-P1-2]: Mid-EOT promoted bench unit cannot dodge lethal corrode DoT
  // ---------------------------------------------------------------------------
  it('[R4-P1-2] ticks corrode DoT on a bench unit promoted mid-EOT so sole survivor cannot dodge lethal corrode gameover', () => {
    const battle0 = enterFirstBattle(6060, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
    ]);
    // Enemy uses non-lethal/defensive passive setup: make enemy slow & weak so both player deaths are strictly from EOT corrode
    const lethalCorrodeState: RunState = {
      ...battle0,
      party: {
        ...battle0.party,
        activeIndex: 0,
        members: [
          {
            ...battle0.party.members[0]!,
            hp: 1,
            shield: 50, // absorbs enemy attack easily, then corrode (20 stacks = 45 dmg? Wait: use shield: 0 & slow enemy that dies? No, enemy atk=0!)
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
          },
          {
            ...battle0.party.members[1]!,
            hp: 1,
            shield: 0,
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
          },
        ],
      },
      battle: {
        ...battle0.battle!,
        enemies: [
          {
            ...battle0.battle!.enemies[0]!,
            hp: 200,
            maxHp: 200,
            atk: 0,
            spd: 1,
            skillIds: ['seal_aegis'],
          },
        ],
      },
    };
    // Adjust active shield to 0 so enemy (seal_aegis -> 0 dmg if non-damaging, or 1 dmg if damaging -> set hp: 2 and enemy skillIds: ['corrode_calm'])
    const safeSetup: RunState = {
      ...lethalCorrodeState,
      party: {
        ...lethalCorrodeState.party,
        members: [
          {
            ...lethalCorrodeState.party.members[0]!,
            hp: 1,
            shield: 0,
          },
          lethalCorrodeState.party.members[1]!,
        ],
      },
      battle: {
        ...lethalCorrodeState.battle!,
        enemies: [
          {
            ...lethalCorrodeState.battle!.enemies[0]!,
            charge: 4,
            maxCharge: 4,
            skillIds: ['seal_bulwark'], // real non-damaging shield skill -> active survives enemy turn with 1 HP and dies strictly at EOT corrode
          },
        ],
      },
    };

    const afterTurn = step(safeSetup, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterTurn.phase).toBe('gameover');
    expect(afterTurn.party.members[0]!.hp).toBe(0);
    expect(afterTurn.party.members[1]!.hp).toBe(0);
    expect(afterTurn.stats.deathCause).toBe('corrode');
  });

  // ---------------------------------------------------------------------------
  // Round-4 Deep Audit [R4-P1-3]: Unsafe-key sanitization parity & speciesId normalization
  // ---------------------------------------------------------------------------
  it('[R4-P1-3] strips unsafe prototype keys in createRun affixes and normalizes codex entry speciesId to map key in mergeMetaFromRun so saves always reload cleanly', () => {
    const storage = createMemoryStorage();
    const run = createRun(7, {
      starterParty: [{ speciesId: 'echo_eave', affixes: ['__proto__', 'constructor', 'affix_stone_shell'] }],
      content: CONTENT_PACK,
    });
    expect(run.party.members[0]?.affixes).toEqual(['affix_stone_shell']);
    expect(saveRunState(run, storage, () => 1000).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    // Mismatched entry.speciesId passed through mergeMetaFromRun must normalize to map key and reload cleanly
    const mismatchedRun: RunState = {
      ...run,
      codex: {
        ...run.codex,
        entries: {
          ...run.codex.entries,
          corrode_moss: {
            speciesId: 'WRONG_ID',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: ['__proto__', 'affix_stone_shell'],
          },
        },
        pactedSpeciesCount: 2,
      },
    };
    const merged = mergeMetaFromRun(null, mismatchedRun);
    expect(merged.codex.entries['corrode_moss']?.speciesId).toBe('corrode_moss');
    expect(merged.codex.entries['corrode_moss']?.discoveredAffixes).toEqual(['affix_stone_shell']);
    expect(saveMetaProgress(merged, storage, () => 1000).ok).toBe(true);
    expect(loadMetaSave(storage).status).toBe('ok');
  });

  // ---------------------------------------------------------------------------
  // Round-4 Deep Audit [R4-P2-4 & R4-P2-5]: Remaining save caps/unsafe-keys & empty-party flee -> gameover
  // ---------------------------------------------------------------------------
  it('[R4-P2-4 & R4-P2-5] rejects dirty newlyPactedSpeciesIds/unsafe uids/oversized battle collections in loadRunSave and transitions empty-party flee to gameover', () => {
    const storage = createMemoryStorage();
    const baseRun = createRun(4411, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });

    // 1. Dirty stats.newlyPactedSpeciesIds rejected
    const dirtyNewlyPacted: RunState = {
      ...baseRun,
      stats: { ...baseRun.stats, newlyPactedSpeciesIds: ['__proto__'] },
    };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(dirtyNewlyPacted),
        state: dirtyNewlyPacted,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 2. Unsafe creature.uid rejected
    const unsafeUidRun: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: [{ ...baseRun.party.members[0]!, uid: '__proto__' }],
      },
    };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(unsafeUidRun),
        state: unsafeUidRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 3. Oversized creature.statuses (> 32) rejected
    const bloatedStatusesRun: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: [
          {
            ...baseRun.party.members[0]!,
            statuses: Array.from({ length: 40 }, (_, i) => ({
              id: `st_${i}`,
              stacks: 1,
              duration: 1,
            })),
          },
        ],
      },
    };
    storage.setItem(
      'nightcodex.run.v1',
      JSON.stringify({
        schemaVersion: 1,
        savedAt: 1000,
        stateHash: stateHash(bloatedStatusesRun),
        state: bloatedStatusesRun,
      }),
    );
    expect(loadRunSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });

    // 4. Empty or all-fainted party fleeing from non-boss battle transitions cleanly to gameover
    const liveBattle = enterFirstBattle(4411, [{ speciesId: 'echo_eave' }]);
    const emptyPartyBattle: RunState = {
      ...liveBattle,
      party: { ...liveBattle.party, members: [], activeIndex: 0 },
      battle: { ...liveBattle.battle!, isBoss: false },
    };
    const afterFlee = step(emptyPartyBattle, { type: 'flee' }, CONTENT_PACK);
    expect(afterFlee.phase).toBe('gameover');
    expect(afterFlee.battle).toBeNull();
    expect(afterFlee.stats.deathCause).toBe('party_defeated');
  });

  // ---------------------------------------------------------------------------
  // Round-5 Audit [P1-1]: Legacy battle save upgrade preserves Enemy A bond progress
  // ---------------------------------------------------------------------------
  it('[R5-P1-1] preserves Enemy A shield_broken and advantage_hits progress when upgrading legacy pre-X-P2-1 battle saves', () => {
    const battle0 = enterFirstBattle(4501, [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_bamboo' }]);
    const template = battle0.battle!.enemies[0]!;
    const e0: CreatureInstance = {
      ...template,
      uid: 'enemy_legacy_A',
      speciesId: 'seal_script', // bondCondition: shield_broken
      hp: 20,
      maxHp: 100,
      shield: 0,
      spd: 1,
      row: 'front',
    };
    const e1: CreatureInstance = {
      ...template,
      uid: 'enemy_legacy_B',
      speciesId: 'corrode_moss',
      hp: 100,
      maxHp: 100,
      shield: 1,
      spd: 1,
      row: 'back',
    };
    const legacyShieldRun: RunState = {
      ...battle0,
      party: {
        ...battle0.party,
        members: [
          { ...battle0.party.members[0]!, hp: 200, maxHp: 200, atk: 30, spd: 99 },
          { ...battle0.party.members[1]!, hp: 200, maxHp: 200, atk: 30, spd: 95 },
        ],
      },
      battle: {
        ...battle0.battle!,
        enemies: [e0, e1],
        enemyShieldBroken: true,
        pactTargetUid: e0.uid,
      },
    };

    // Breaking Enemy B on a legacy shield_broken save MUST NOT wipe Enemy A's bond progress
    const afterBreakB = step(legacyShieldRun, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(afterBreakB.battle?.brokenEnemyUids).toBeUndefined();
    expect(afterBreakB.battle?.pactFactors.conditionMet).toBe(true);
    const pactA = step(afterBreakB, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(pactA.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);

    // Same guarantee for legacy advantage_hits save (echo_chime requires 2 advantage hits)
    const advE0: CreatureInstance = {
      ...e0,
      uid: 'enemy_adv_A',
      speciesId: 'echo_chime', // metal, bondCondition: advantage_hits: 2
      hp: 80,
      maxHp: 100,
      shield: 0,
    };
    const advE1: CreatureInstance = {
      ...e1,
      uid: 'enemy_adv_B',
      speciesId: 'seal_stele', // earth (wood > earth advantage from corrode_moss)
      element: 'earth',
      hp: 100,
      maxHp: 100,
      shield: 0,
    };
    const legacyAdvRun: RunState = {
      ...legacyShieldRun,
      battle: {
        ...legacyShieldRun.battle!,
        enemies: [advE0, advE1],
        enemyShieldBroken: false,
        enemyAdvantageHits: 2,
        pactTargetUid: advE0.uid,
      },
    };
    const afterAdvHitB = step(legacyAdvRun, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(afterAdvHitB.battle?.enemyAdvantageHits).toBeGreaterThanOrEqual(3);
    expect(afterAdvHitB.battle?.enemyAdvantageHitsByUid).toBeUndefined();
    expect(afterAdvHitB.battle?.pactFactors.conditionMet).toBe(true);
    const pactAdvA = step(afterAdvHitB, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(pactAdvA.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Round-5 Audit [P1-2]: HUD bench corrode tooltip matches lethal sim bench corrode
  // ---------------------------------------------------------------------------
  it('[R5-P1-2] warns accurately in HUD status tooltip that bench corrode still ticks HP at end of turn', () => {
    const battle0 = enterFirstBattle(4502, [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }]);
    const benchCorroded: RunState = {
      ...battle0,
      party: {
        ...battle0.party,
        activeIndex: 0,
        members: [
          { ...battle0.party.members[0]!, hp: 80, maxHp: 80, row: 'front' },
          {
            ...battle0.party.members[1]!,
            hp: 40,
            maxHp: 60,
            row: 'back',
            statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
          },
        ],
      },
    };
    const vm = projectRunStateToViewModel(benchCorroded, { content: CONTENT_PACK });
    activeDom = installMiniDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    hud.update(vm, { isPreview: false });

    const slots = activeDom.host.findAll((el) => el.className.split(/\s+/).includes('nc-party-slot'));
    const benchSlot = slots[1];
    const benchBadges =
      benchSlot?.findAll((el) => el.className.split(/\s+/).includes('nc-status-badge')) ?? [];
    const corrodeBadge = benchBadges.find((b) => b.textContent.includes('蚀'));
    expect(corrodeBadge).toBeDefined();
    expect(corrodeBadge!.title).not.toContain('后排暂不扣血');
    expect(corrodeBadge!.title).toContain('回合末');
    expect(corrodeBadge!.title).toContain('后排');
    hud.destroy();
  });

  // ---------------------------------------------------------------------------
  // Round-5 Audit [P1-3]: Reject phantom battle UIDs, adv-hit sum mismatch, and duplicate UIDs
  // ---------------------------------------------------------------------------
  it('[R5-P1-3] rejects phantom brokenEnemyUids, advantage-hit sum mismatches, phantom pactTargetUid, and duplicate unit UIDs in loadRunSave', () => {
    const storage = createMemoryStorage();
    const baseBattle = enterFirstBattle(4503, [{ speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }]);
    const realEnemyUid = baseBattle.battle!.enemies[0]!.uid;

    const assertCorrupted = (badRun: RunState, label: string): void => {
      storage.setItem(
        'nightcodex.run.v1',
        JSON.stringify({
          schemaVersion: 1,
          savedAt: 1000,
          stateHash: stateHash(badRun),
          state: badRun,
        }),
      );
      expect(loadRunSave(storage), label).toEqual({ status: 'corrupted', reason: 'invalid_run_fields' });
    };

    assertCorrupted(
      {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          enemyShieldBroken: true,
          brokenEnemyUids: ['phantom_enemy_uid'],
        },
      },
      'phantom UID in brokenEnemyUids',
    );

    assertCorrupted(
      {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          enemyAdvantageHits: 2,
          enemyAdvantageHitsByUid: { phantom_enemy_uid: 2 },
        },
      },
      'phantom UID in enemyAdvantageHitsByUid',
    );

    assertCorrupted(
      {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          enemyAdvantageHits: 5,
          enemyAdvantageHitsByUid: { [realEnemyUid]: 1 },
        },
      },
      'sum mismatch in enemyAdvantageHitsByUid (1 !== 5)',
    );

    assertCorrupted(
      {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          pactTargetUid: 'phantom_pact_target',
        },
      },
      'phantom pactTargetUid not in battle.enemies',
    );

    const dupEnemy = baseBattle.battle!.enemies[0]!;
    assertCorrupted(
      {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          enemies: [dupEnemy, { ...dupEnemy, row: 'back' }],
        },
      },
      'duplicate battle.enemies UIDs',
    );

    const dupMember = baseBattle.party.members[0]!;
    assertCorrupted(
      {
        ...baseBattle,
        party: {
          ...baseBattle.party,
          members: [dupMember, { ...dupMember, row: 'back' }],
        },
      },
      'duplicate party.members UIDs',
    );
  });

  // ---------------------------------------------------------------------------
  // Round-5 Audit [P2-4]: Staggered WebAudio scheduling cannot bypass 45ms throttle
  // ---------------------------------------------------------------------------
  it('[R5-P2-4] keeps staggered WebAudio cues within the 45ms throttle window and never overwrites lastCueTime backward', () => {
    let nowCtx = 10.0;
    const noop = (): void => {};
    const makeParam = () => ({
      value: 0,
      setValueAtTime: noop,
      linearRampToValueAtTime: noop,
      exponentialRampToValueAtTime: noop,
      cancelScheduledValues: noop,
    });
    const makeNode = () => ({
      connect: noop,
      disconnect: noop,
      start: noop,
      stop: noop,
      gain: makeParam(),
      frequency: makeParam(),
      Q: makeParam(),
      detune: makeParam(),
      threshold: makeParam(),
      knee: makeParam(),
      ratio: makeParam(),
      attack: makeParam(),
      release: makeParam(),
      type: 'sine',
      onended: null,
    });
    const fakeCtx = {
      get currentTime() {
        return nowCtx;
      },
      state: 'running',
      sampleRate: 44100,
      destination: {},
      createGain: makeNode,
      createOscillator: makeNode,
      createBiquadFilter: makeNode,
      createBufferSource: makeNode,
      createDynamicsCompressor: makeNode,
      createBuffer: (_c: number, l: number) => ({
        duration: l / 44100,
        getChannelData: () => new Float32Array(l),
      }),
      resume: () => Promise.resolve(),
      close: () => Promise.resolve(),
    } as unknown as AudioContext;

    const audio = new NightcodexAudio({ createContext: () => fakeCtx });
    expect(audio.unlock()).toBe(true);

    // Turn 1: staggered 0ms / 55ms / 110ms -> all 3 >= 45ms apart -> allowed
    expect([0, 0.055, 0.11].map((d) => audio.playCue('hit-light', { delaySec: d }))).toEqual([
      true,
      true,
      true,
    ]);

    // Turn 2 only 20ms later: all 3 cues fall inside the 45ms window of the last scheduled cue (10.110s)
    nowCtx = 10.02;
    expect([0, 0.055, 0.11].map((d) => audio.playCue('hit-light', { delaySec: d }))).toEqual([
      false,
      false,
      false,
    ]);

    // Turn 3 after >= 45ms past 10.110s (10.160s) -> allowed again!
    nowCtx = 10.16;
    expect(audio.playCue('hit-light')).toBe(true);

    // Exact-timestamp (0ms collision) on a moving AudioContext clock MUST be throttled even when wall clock advanced!
    let fakeWall = 10_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeWall);
    try {
      nowCtx = 20.0;
      expect(audio.playCue('hit-light', { delaySec: 0.11 })).toBe(true); // plays at 20.110
      nowCtx = 20.11;
      fakeWall = 10_110;
      expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(false); // exact 0ms collision at 20.110 -> throttled!
      nowCtx = 20.155;
      fakeWall = 10_155;
      expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(true); // >= 45ms after 20.110 -> allowed

      // Frozen AudioContext clock (e.g. OfflineAudioContext / stalled thread at 0) MUST NOT lock out forever once wall clock catches up!
      nowCtx = 0.0;
      fakeWall = 20_000;
      expect([0, 0.055, 0.11].map((d) => audio.playCue('hit-light', { delaySec: d }))).toEqual([
        true,
        true,
        true,
      ]);
      // Still frozen 20ms later -> throttled
      fakeWall = 20_020;
      expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(false);
      // Still frozen 200ms later (past 110ms delay + 45ms throttle) -> unblocked!
      fakeWall = 20_200;
      expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }

    // Genuine AudioContext clock reset (e.g. context recreated at 0.0s) -> allowed!
    nowCtx = 30.0;
    expect(audio.playCue('hit-light')).toBe(true);
    nowCtx = 0.01;
    expect(audio.playCue('hit-light')).toBe(true);
    audio.dispose();
  });

  // ---------------------------------------------------------------------------
  // Round-5 Audit [P2-5]: Empty-party restart uses real ContentPack species (no phantom starter_echo)
  // ---------------------------------------------------------------------------
  it('[R5-P2-5] falls back to a real ContentPack species on empty-party restart without polluting codex with starter_echo', () => {
    const base = createRun(4505, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const emptyPartyRun: RunState = {
      ...base,
      party: { ...base.party, members: [], activeIndex: 0 },
    };
    const restarted = step(emptyPartyRun, { type: 'restart' }, CONTENT_PACK);
    const meta = mergeMetaFromRun(null, restarted, {
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });

    expect(restarted.party.members).toHaveLength(1);
    const fallbackSpeciesId = restarted.party.members[0]!.speciesId;
    // R31-3: empty-party restart uses canonical order-invariant fallback
    // (`defaultStarterSpeciesIds[0]`, else lexicographically first valid species) instead of raw `species[0]`.
    const expectedFallbackId =
      CONTENT_PACK.defaultStarterSpeciesIds?.[0] ??
      [...CONTENT_PACK.species.map((s) => s.id)].sort()[0];
    expect(fallbackSpeciesId).toBe(expectedFallbackId);
    expect(CONTENT_PACK.species.some((s) => s.id === fallbackSpeciesId)).toBe(true);
    expect(restarted.codex.entries['starter_echo']).toBeUndefined();
    expect(meta.codex.entries['starter_echo']).toBeUndefined();
  });
});
