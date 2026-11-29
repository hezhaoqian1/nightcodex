import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { shouldIdleRedrawStage, shouldPreventStageKeyDefault } from '../src/scenes/sceneHelpers';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type RunState,
  type ShrineOffer,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView } from '../src/ui/viewModel';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function positionAdjacentToFirstShrine(state: RunState): {
  readonly positioned: RunState;
  readonly dir: Direction;
  readonly shrineId: string;
} {
  const shrine = state.dungeon.shrines.find((s) => !s.claimed);
  if (shrine === undefined) {
    throw new Error('Expected an unclaimed shrine on current floor');
  }
  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const cand of offsets) {
    const px = shrine.pos.x + cand.dx;
    const py = shrine.pos.y + cand.dy;
    const tile = state.dungeon.tiles[py * state.dungeon.width + px];
    if (tile !== undefined && tile !== 'wall') {
      const positioned: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        },
      };
      return { positioned, dir: cand.dir, shrineId: shrine.id };
    }
  }
  throw new Error('Expected at least one walkable tile adjacent to shrine');
}

function stepOntoFirstShrine(state: RunState, content: ContentPack = CONTENT_PACK): RunState {
  const { positioned, dir } = positionAdjacentToFirstShrine(state);
  return step(deepFreeze(positioned), { type: 'move', dir }, content);
}

// ---------------------------------------------------------------------------
// Minimal headless DOM stub for mountShrineOfferModal hygiene tests
// ---------------------------------------------------------------------------
interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    const payload = { target: this, ...event };
    for (const entry of [...this.listeners]) {
      if (entry.type === type) {
        entry.listener(payload);
      }
    }
  }

  public blur(): void {
    // No-op in headless stub
  }

  public focusCount = 0;
  public isConnected = true;

  public focus(): void {
    this.focusCount += 1;
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) {
      doc.activeElement = this;
    }
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null;
  }
}

const GLOBAL_DOM_KEYS = ['document', 'window', 'HTMLElement', 'HTMLButtonElement'] as const;

interface InstalledFakeDom {
  readonly host: FakeElement;
  readonly document: {
    activeElement: FakeElement | null;
    createElement(tag: string): FakeElement;
  };
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKey: (
    key: string,
    opts?: { readonly shiftKey?: boolean; readonly defaultPrevented?: boolean },
  ) => { readonly defaultPrevented: boolean };
  readonly restore: () => void;
}

function installFakeDom(options?: { readonly omitHtmlElement?: boolean }): InstalledFakeDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const windowListeners: ListenerEntry[] = [];
  const fakeDocument: {
    activeElement: FakeElement | null;
    createElement(tag: string): FakeElement;
  } = {
    activeElement: null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  const fakeWindow = {
    addEventListener(type: string, listener: (event: unknown) => void): void {
      windowListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      const idx = windowListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });
  if (options?.omitHtmlElement === true) {
    Reflect.deleteProperty(globalThis, 'HTMLElement');
    Reflect.deleteProperty(globalThis, 'HTMLButtonElement');
  } else {
    Object.defineProperty(globalThis, 'HTMLElement', {
      value: FakeElement,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'HTMLButtonElement', {
      value: FakeElement,
      configurable: true,
      writable: true,
    });
  }

  const host = new FakeElement('div');
  return {
    host,
    document: fakeDocument,
    windowListeners,
    dispatchWindowKey(key, opts) {
      const evt = {
        key,
        shiftKey: opts?.shiftKey ?? false,
        defaultPrevented: opts?.defaultPrevented ?? false,
        preventDefault() {
          evt.defaultPrevented = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(evt);
        }
      }
      return evt;
    },
    restore() {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

let activeDom: InstalledFakeDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('Shrine 3-Choose-1 Relic Choice + Skip (祭坛遗物三选一 + 跳过权)', () => {
  it('keeps default createRun / shrine auto-grant / stateHash / runtime exports 100% backward compatible', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const defaultRun = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const explicitFalseRun = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      shrineChoiceMode: false,
    });

    expect('shrineChoiceMode' in defaultRun).toBe(false);
    expect('pendingShrineOffer' in defaultRun).toBe(false);
    expect('shrineChoiceMode' in explicitFalseRun).toBe(false);
    expect('pendingShrineOffer' in explicitFalseRun).toBe(false);
    expect(stateHash(defaultRun)).toBe(stateHash(explicitFalseRun));

    const afterShrine = stepOntoFirstShrine(defaultRun, CONTENT_PACK);
    expect(afterShrine.relics).toHaveLength(1);
    expect('pendingShrineOffer' in afterShrine).toBe(false);
    expect(afterShrine.lastEvents.some((ev) => ev.type === 'shrine_claimed')).toBe(true);
  });

  it('rolls 3 distinct deterministic unclaimed relics when shrineChoiceMode is true while applying heal/revive/hostility calm', () => {
    const baseA = createRun(778899, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const baseB = createRun(778899, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    expect(baseA.shrineChoiceMode).toBe(true);
    expect('pendingShrineOffer' in baseA).toBe(false);

    // Wound active ally, faint bench ally, add hostility, and pre-hold 2 relics
    const heldIds = [CONTENT_PACK.relics[0]!.id, CONTENT_PACK.relics[1]!.id];
    const preparedA: RunState = {
      ...baseA,
      floorHostility: 18,
      relics: heldIds.map((id) => ({
        id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
      party: {
        ...baseA.party,
        members: [
          { ...baseA.party.members[0]!, hp: Math.max(1, baseA.party.members[0]!.maxHp - 20) },
          { ...baseA.party.members[1]!, hp: 0 },
        ],
      },
    };
    const preparedB: RunState = {
      ...baseB,
      floorHostility: 18,
      relics: preparedA.relics,
      party: preparedA.party,
    };

    const offeredA = stepOntoFirstShrine(preparedA, CONTENT_PACK);
    const offeredB = stepOntoFirstShrine(preparedB, CONTENT_PACK);

    // Determinism
    expect(stateHash(offeredA)).toBe(stateHash(offeredB));
    expect(offeredA.phase).toBe('explore');
    expect(offeredA.floorHostility).toBe(8);
    expect(offeredA.party.members[0]!.hp).toBeGreaterThan(preparedA.party.members[0]!.hp);
    expect(offeredA.party.members[1]!.hp).toBeGreaterThan(0);
    // Relic not auto-granted yet
    expect(offeredA.relics.map((r) => r.id)).toEqual(heldIds);
    expect(offeredA.lastEvents.some((ev) => ev.type === 'shrine_claimed')).toBe(true);

    // Shrine marked claimed
    const offer = offeredA.pendingShrineOffer;
    expect(offer).toBeDefined();
    expect(offer).not.toBeNull();
    expect(offeredA.dungeon.shrines.find((s) => s.id === offer!.shrineId)?.claimed).toBe(true);
    expect(offer!.relicIds).toHaveLength(3);
    expect(new Set(offer!.relicIds).size).toBe(3);
    for (const id of offer!.relicIds) {
      expect(heldIds).not.toContain(id);
      expect(CONTENT_PACK.relics.some((r) => r.id === id)).toBe(true);
    }

    // Also supports claiming via `interact` when already placed on an unclaimed shrine
    const shrine = baseA.dungeon.shrines.find((s) => !s.claimed)!;
    const standingOnShrine: RunState = deepFreeze({
      ...baseA,
      dungeon: {
        ...baseA.dungeon,
        playerPos: { ...shrine.pos },
        encounters: baseA.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    const viaInteract = step(standingOnShrine, { type: 'interact' }, CONTENT_PACK);
    expect(viaInteract.pendingShrineOffer?.shrineId).toBe(shrine.id);
    expect(viaInteract.pendingShrineOffer?.relicIds).toHaveLength(3);
    expect(viaInteract.dungeon.shrines.find((s) => s.id === shrine.id)?.claimed).toBe(true);
  });

  it('offers fewer than 3 relics when pool is nearly exhausted and omits pendingShrineOffer when 0 unclaimed relics remain', () => {
    const twoRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: CONTENT_PACK.relics.slice(0, 2),
    };
    const run2 = createRun(332211, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: twoRelicPack,
      shrineChoiceMode: true,
    });
    const offered2 = stepOntoFirstShrine(run2, twoRelicPack);
    expect(offered2.pendingShrineOffer?.relicIds).toHaveLength(2);
    expect(new Set(offered2.pendingShrineOffer?.relicIds).size).toBe(2);

    // Exhaust all relics in twoRelicPack -> 0 unclaimed -> pendingShrineOffer omitted
    const allHeldRun: RunState = {
      ...run2,
      relics: twoRelicPack.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    };
    const offered0 = stepOntoFirstShrine(allHeldRun, twoRelicPack);
    expect('pendingShrineOffer' in offered0).toBe(false);
    expect(offered0.pendingShrineOffer).toBeUndefined();
    expect(offered0.relics).toHaveLength(2);
  });

  it('blocks move, wait, interact, and descend safely while pendingShrineOffer is active', () => {
    const start = createRun(556677, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const pending = deepFreeze(stepOntoFirstShrine(start, CONTENT_PACK));
    expect(pending.pendingShrineOffer?.relicIds).toHaveLength(3);

    const onStairsPending: RunState = deepFreeze({
      ...pending,
      dungeon: {
        ...pending.dungeon,
        playerPos: { ...pending.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    });

    const blockedInputs = [
      { type: 'move', dir: 'up' as const },
      { type: 'move', dir: 'right' as const },
      { type: 'wait' as const },
      { type: 'interact' as const },
      { type: 'descend' as const },
    ] as const;

    for (const input of blockedInputs) {
      const next = step(onStairsPending, input, CONTENT_PACK);
      expect(next.dungeon.playerPos).toEqual(onStairsPending.dungeon.playerPos);
      expect(next.floor).toBe(onStairsPending.floor);
      expect(next.stats.stepsTaken).toBe(onStairsPending.stats.stepsTaken);
      expect(next.rngState).toEqual(onStairsPending.rngState);
      expect(next.pendingShrineOffer).toEqual(onStairsPending.pendingShrineOffer);
      expect(next.relics).toEqual(onStairsPending.relics);
      expect(next.lastEvents[0]?.type).toBe('action_ignored');
    }
  });

  it('picks optionIndex 0/1/2 cleanly, applies modify_max_hp_bp and visionRadiusDelta, clears pendingShrineOffer, and ignores invalid indices', () => {
    const maxHpRelic = CONTENT_PACK.relics.find((r) =>
      [...r.effects, ...(r.downside ? [r.downside] : [])].some(
        (t) => t.op.op === 'modify_max_hp_bp',
      ),
    );
    const lanternRelic = CONTENT_PACK.relics.find((r) => r.id === 'relic_night_lantern');
    const neutralRelic = CONTENT_PACK.relics.find(
      (r) => r.id !== maxHpRelic?.id && r.id !== lanternRelic?.id,
    );
    expect(maxHpRelic).toBeDefined();
    expect(lanternRelic).toBeDefined();
    expect(neutralRelic).toBeDefined();

    const threePack: ContentPack = {
      ...CONTENT_PACK,
      relics: [maxHpRelic!, lanternRelic!, neutralRelic!],
    };
    const start = createRun(123456, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'echo_eave' }],
      content: threePack,
      shrineChoiceMode: true,
    });
    const pending = deepFreeze(stepOntoFirstShrine(start, threePack));
    const offer = pending.pendingShrineOffer!;
    expect(offer.relicIds).toHaveLength(3);

    // Invalid optionIndex values must be safe no-ops keeping pendingShrineOffer intact
    const invalidIndices = [Number.NaN, Number.POSITIVE_INFINITY, 1.5, -0.5, -2, 3, 99];
    for (const badIndex of invalidIndices) {
      const ignored = step(pending, { type: 'choose_reward', optionIndex: badIndex }, threePack);
      expect(ignored.pendingShrineOffer).toEqual(offer);
      expect(ignored.relics).toEqual(pending.relics);
      expect(ignored.party).toEqual(pending.party);
      expect(ignored.rngState).toEqual(pending.rngState);
    }

    // Pick each index 0, 1, 2 from the frozen pending snapshot and verify exact effects
    for (let idx = 0; idx < 3; idx += 1) {
      const chosenId = offer.relicIds[idx]!;
      const picked = step(pending, { type: 'choose_reward', optionIndex: idx }, threePack);
      expect('pendingShrineOffer' in picked).toBe(false);
      expect(picked.pendingShrineOffer).toBeUndefined();
      expect(picked.tick).toBe(pending.tick + 1);
      expect(picked.relics.map((r) => r.id)).toEqual([chosenId]);
      expect(
        picked.lastEvents.some((ev) => ev.type === 'shrine_claimed' && ev.shrineId === offer.shrineId),
      ).toBe(true);

      if (chosenId === maxHpRelic!.id) {
        const modOp = [...maxHpRelic!.effects, ...(maxHpRelic!.downside ? [maxHpRelic!.downside] : [])].find(
          (t) => t.op.op === 'modify_max_hp_bp',
        )!.op;
        if (modOp.op === 'modify_max_hp_bp') {
          const expectedMaxHp = Math.max(
            1,
            Math.floor((pending.party.members[0]!.maxHp * (10000 + modOp.value) + 5000) / 10000),
          );
          expect(picked.party.members[0]!.maxHp).toBe(expectedMaxHp);
        }
      }
      if (chosenId === lanternRelic!.id) {
        expect(picked.dungeon.visionRadius).toBe(8);
      }
    }
  });

  it('skips cleanly on optionIndex -1 without taking any relic and preserves shrineChoiceMode across restart while clearing offer', () => {
    const start = createRun(909090, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const pending = deepFreeze(stepOntoFirstShrine(start, CONTENT_PACK));
    expect(pending.pendingShrineOffer?.relicIds).toHaveLength(3);

    // Skip with -1
    const skipped = step(pending, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect('pendingShrineOffer' in skipped).toBe(false);
    expect(skipped.pendingShrineOffer).toBeUndefined();
    expect(skipped.tick).toBe(pending.tick + 1);
    expect(skipped.relics).toEqual([]);
    expect(skipped.party).toEqual(pending.party);

    // After skip, exploration actions work again (wait increments stepsTaken)
    const afterWait = step(skipped, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait.stats.stepsTaken).toBe(skipped.stats.stepsTaken + 1);

    // Restart while offer is pending: clears pendingShrineOffer and preserves shrineChoiceMode: true
    const restarted = step(pending, { type: 'restart', seed: 444444 }, CONTENT_PACK);
    expect(restarted.shrineChoiceMode).toBe(true);
    expect('pendingShrineOffer' in restarted).toBe(false);
    expect(restarted.pendingShrineOffer).toBeUndefined();
    expect(restarted.relics).toEqual([]);
    expect(restarted.floor).toBe(1);

    // Default run restart still omits shrineChoiceMode
    const defaultRun = createRun(444444, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const restartedDefault = step(defaultRun, { type: 'restart', seed: 555555 }, CONTENT_PACK);
    expect('shrineChoiceMode' in restartedDefault).toBe(false);
  });

  it('round-trips mid-shrine-offer & post-skip saves via storage.ts and rejects corrupted shrineChoiceMode / pendingShrineOffer', () => {
    const storage = createMemoryStorage();
    const start = createRun(881234, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const pending = stepOntoFirstShrine(start, CONTENT_PACK);

    // 1. Mid-shrine-offer round-trip
    expect(saveRunState(pending, storage).ok).toBe(true);
    const loadedPending = loadRunSave(storage);
    expect(loadedPending.status).toBe('ok');
    if (loadedPending.status === 'ok') {
      expect(loadedPending.data.state.shrineChoiceMode).toBe(true);
      expect(loadedPending.data.state.pendingShrineOffer).toEqual(pending.pendingShrineOffer);
      expect(stateHash(loadedPending.data.state)).toBe(stateHash(pending));
    }

    // 2. Post-skip round-trip (must validate reward_chosen with optionIndex: -1!)
    const skipped = step(pending, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(saveRunState(skipped, storage).ok).toBe(true);
    const loadedSkipped = loadRunSave(storage);
    expect(loadedSkipped.status).toBe('ok');
    if (loadedSkipped.status === 'ok') {
      expect(loadedSkipped.data.state.pendingShrineOffer).toBeUndefined();
      expect(stateHash(loadedSkipped.data.state)).toBe(stateHash(skipped));
    }

    // 3. Corrupted payloads rejected cleanly
    const writeTampered = (mutated: unknown): ReturnType<typeof loadRunSave> => {
      const castState = mutated as RunState;
      storage.setItem(
        'nightcodex.run.v1',
        JSON.stringify({
          schemaVersion: 1,
          savedAt: 1000,
          stateHash: stateHash(castState),
          state: castState,
        }),
      );
      return loadRunSave(storage);
    };

    const badCases: readonly { readonly label: string; readonly state: unknown }[] = [
      { label: 'non-boolean shrineChoiceMode', state: { ...pending, shrineChoiceMode: 'true' } },
      { label: 'array pendingShrineOffer', state: { ...pending, pendingShrineOffer: [] } },
      {
        label: 'empty shrineId',
        state: { ...pending, pendingShrineOffer: { shrineId: '', relicIds: ['relic_night_lantern'] } },
      },
      {
        label: 'untrimmed shrineId',
        state: { ...pending, pendingShrineOffer: { shrineId: ' s1 ', relicIds: ['relic_night_lantern'] } },
      },
      {
        label: 'empty relicIds',
        state: { ...pending, pendingShrineOffer: { shrineId: 's1', relicIds: [] } },
      },
      {
        label: '4 relicIds (> 3)',
        state: {
          ...pending,
          pendingShrineOffer: {
            shrineId: 's1',
            relicIds: CONTENT_PACK.relics.slice(0, 4).map((r) => r.id),
          },
        },
      },
      {
        label: 'duplicate relicIds',
        state: {
          ...pending,
          pendingShrineOffer: {
            shrineId: 's1',
            relicIds: ['relic_night_lantern', 'relic_night_lantern'],
          },
        },
      },
      {
        label: 'untrimmed relicId',
        state: {
          ...pending,
          pendingShrineOffer: { shrineId: 's1', relicIds: [' relic_night_lantern'] },
        },
      },
      {
        label: 'unsafe prototype key in relicIds',
        state: {
          ...pending,
          pendingShrineOffer: { shrineId: 's1', relicIds: ['__proto__'] },
        },
      },
      {
        label: 'phantom shrineId not in dungeon.shrines',
        state: {
          ...pending,
          pendingShrineOffer: {
            shrineId: 'phantom-shrine-99',
            relicIds: [pending.pendingShrineOffer!.relicIds[0]!],
          },
        },
      },
      {
        label: 'unclaimed shrineId in dungeon.shrines',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            shrines: pending.dungeon.shrines.map((s) => ({ ...s, claimed: false })),
          },
        },
      },
      {
        label: 'offered relic already held in state.relics',
        state: {
          ...pending,
          relics: [
            {
              id: pending.pendingShrineOffer!.relicIds[0]!,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
        },
      },
      {
        label: 'pendingShrineOffer outside explore phase (victory)',
        state: {
          ...pending,
          phase: 'victory',
          battle: null,
        },
      },
      {
        label: 'phase:reward with null pendingShrineOffer strictly rejected (R2-P1 / R3-P2-1)',
        state: {
          ...pending,
          phase: 'reward',
          battle: null,
          pendingShrineOffer: null,
        },
      },
      {
        label: 'phase:reward with active pendingShrineOffer strictly rejected',
        state: {
          ...pending,
          phase: 'reward',
          battle: null,
        },
      },
      {
        label: 'shrineChoiceMode:false with pendingShrineOffer present strictly rejected',
        state: {
          ...pending,
          shrineChoiceMode: false,
        },
      },
      {
        label: 'omitted shrineChoiceMode with pendingShrineOffer present strictly rejected',
        state: (() => {
          const { shrineChoiceMode: _omitted, ...rest } = pending;
          return rest;
        })(),
      },
    ];

    for (const tc of badCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('projects pendingShrineOffer into UiViewModel.shrineOffer with full RelicView details and helpful whisper', () => {
    const start = createRun(654321, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const vmBefore = projectRunStateToViewModel(start, { content: CONTENT_PACK });
    expect(vmBefore.shrineOffer ?? null).toBeNull();

    const pending = stepOntoFirstShrine(start, CONTENT_PACK);
    const offer: ShrineOffer = pending.pendingShrineOffer!;
    const vmPending = projectRunStateToViewModel(pending, { content: CONTENT_PACK });

    expect(vmPending.shrineOffer).toBeDefined();
    expect(vmPending.shrineOffer?.shrineId).toBe(offer.shrineId);
    expect(vmPending.shrineOffer?.options).toHaveLength(offer.relicIds.length);
    for (let i = 0; i < offer.relicIds.length; i += 1) {
      const def = CONTENT_PACK.relics.find((r) => r.id === offer.relicIds[i])!;
      const opt = vmPending.shrineOffer!.options[i]!;
      expect(opt.id).toBe(def.id);
      expect(opt.name).toBe(def.name);
      expect(opt.category).toBe(def.category);
      expect(opt.upside).toBe(def.upsideSummary);
      expect(opt.downside).toBe(def.downsideSummary);
    }
    expect(vmPending.latestEventLine).toContain('祭坛启封');
    expect(vmPending.latestEventLine).toContain('跳过');
  });

  it('mounts ShrineOfferModal, renders 1-3 cards with category/upside/downside/shortcuts, handles pick & skip, and cleans up on destroy', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });

    expect(modal.isOpen()).toBe(false);

    const combatRelic = CONTENT_PACK.relics.find((r) => r.category === 'combat')!;
    const dungeonRelic = CONTENT_PACK.relics.find((r) => r.category === 'dungeon')!;
    const pactRelic = CONTENT_PACK.relics.find((r) => r.category === 'pact')!;

    const offerView: ShrineOfferView = {
      shrineId: 'shrine-1-0',
      options: [combatRelic, dungeonRelic, pactRelic].map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        upside: r.upsideSummary,
        downside: r.downsideSummary,
        charges: null,
        active: true,
      })),
    };

    const prevTriggerBtn = new FakeElement('button');
    prevTriggerBtn.focus();

    modal.update(offerView);
    expect(modal.isOpen()).toBe(true);

    const cards = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-shrine-card'),
    );
    expect(cards).toHaveLength(3);
    // Opening focuses the first option card for immediate keyboard accessibility
    expect(cards[0]!.focusCount).toBe(1);

    expect(cards[0]!.textContent).toContain('[1]');
    expect(cards[0]!.textContent).toContain('战斗遗物');
    expect(cards[0]!.textContent).toContain(combatRelic.name);
    expect(cards[0]!.textContent).toContain('▲ 增益');
    expect(cards[0]!.textContent).toContain(combatRelic.upsideSummary);
    expect(cards[0]!.textContent).toContain('▼ 代价');
    expect(cards[0]!.textContent).toContain(combatRelic.downsideSummary);

    expect(cards[1]!.textContent).toContain('[2]');
    expect(cards[1]!.textContent).toContain('地牢遗物');
    expect(cards[1]!.textContent).toContain(dungeonRelic.name);

    expect(cards[2]!.textContent).toContain('[3]');
    expect(cards[2]!.textContent).toContain('结契遗物');
    expect(cards[2]!.textContent).toContain(pactRelic.name);

    // Click each card -> invokes onPick with exact index
    cards[0]!.dispatch('click');
    cards[2]!.dispatch('click');
    expect(onPick).toHaveBeenNthCalledWith(1, 0);
    expect(onPick).toHaveBeenNthCalledWith(2, 2);

    // Skip button
    const skipBtn = activeDom.host.findByClass('nc-shrine-skip-btn');
    expect(skipBtn).not.toBeNull();
    expect(skipBtn!.textContent).toContain('[0]');
    expect(skipBtn!.textContent).toContain('[S]');
    expect(skipBtn!.textContent).toContain('[Esc]');
    expect(skipBtn!.textContent).toContain('跳过');
    skipBtn!.dispatch('click');
    expect(onSkip).toHaveBeenCalledTimes(1);

    // Closing with null restores focus to previously focused control
    const focusCountBeforeClose = prevTriggerBtn.focusCount;
    modal.update(null);
    expect(modal.isOpen()).toBe(false);
    expect(prevTriggerBtn.focusCount).toBe(focusCountBeforeClose + 1);

    // 1-option offer works cleanly
    modal.update({ shrineId: 'shrine-2-0', options: [offerView.options[0]!] });
    expect(modal.isOpen()).toBe(true);
    expect(
      activeDom.host.findAll((el) => el.className.split(/\s+/).includes('nc-shrine-card')),
    ).toHaveLength(1);

    // Clean teardown removes DOM and listeners
    const allButtonsBeforeDestroy = activeDom.host.findAll((el) => el.tagName === 'BUTTON');
    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.host.children).toHaveLength(0);
    for (const btn of allButtonsBeforeDestroy) {
      expect(btn.listeners).toHaveLength(0);
    }
    // Updating after destroy is a safe no-op
    modal.update(offerView);
    expect(modal.isOpen()).toBe(false);
  });

  it('pauses idle stage redraws while shrineOfferOpen is true and passes originality redline across shrine modal files', () => {
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: false,
        codexOpen: false,
        settlementOpen: false,
        shrineOfferOpen: true,
        reducedMotion: false,
        frameAccumSec: 1.0,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);

    expect(
      shouldPreventStageKeyDefault('Space', {
        codexOpen: false,
        settlementOpen: false,
        shrineOfferOpen: true,
        isInteractiveTarget: true,
      }),
    ).toBe(false);

    const filesToScan = [
      'src/ui/shrineOfferModal.ts',
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/styles.css',
    ];
    for (const rel of filesToScan) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(content), `Originality check failed for ${rel}`).toBeNull();
    }

    // Verify ExploreScene clears held movement whenever Shrine Offer Modal opens (cd7f3de integration)
    const exploreSrc = fs.readFileSync(path.resolve('src/scenes/ExploreScene.ts'), 'utf8');
    expect(exploreSrc).toContain('nextShrineOffer !== null');
    expect(exploreSrc).toContain('shrineOfferActive');
    expect(exploreSrc).toContain("event.code === 'KeyS'");
    expect(exploreSrc).toContain('nextState.pendingShrineOffer != null');
    // Expanded 50-relic CONTENT_PACK compatibility
    expect(CONTENT_PACK.relics.length).toBeGreaterThanOrEqual(50);

    // P3 CSS reduced-motion parity: .nc-shrine-card suppresses transitions & hover transform under prefers-reduced-motion: reduce
    const stylesSrc = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const rmMatch = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(
      stylesSrc,
    );
    expect(rmMatch).not.toBeNull();
    expect(rmMatch?.[1]).toContain('.nc-shrine-card');
    expect(rmMatch?.[1]).toContain('.nc-shrine-card:hover');
  });

  it('[RedTeam P1] mounts and updates ShrineOfferModal safely when globalThis.HTMLElement is undefined', () => {
    activeDom = installFakeDom({ omitHtmlElement: true });
    expect(typeof (globalThis as { HTMLElement?: unknown }).HTMLElement).toBe('undefined');

    const prevTrigger = new FakeElement('button');
    prevTrigger.focus();

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const r0 = CONTENT_PACK.relics[0]!;
    const offerView: ShrineOfferView = {
      shrineId: 'shrine-1-0',
      options: [
        {
          id: r0.id,
          name: r0.name,
          category: r0.category,
          upside: r0.upsideSummary,
          downside: r0.downsideSummary,
          charges: null,
          active: true,
        },
      ],
    };

    expect(() => modal.update(offerView)).not.toThrow();
    expect(modal.isOpen()).toBe(true);
    const cards = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-shrine-card'),
    );
    expect(cards).toHaveLength(1);
    expect(activeDom.document.activeElement).toBe(cards[0]);

    const prevFocusCount = prevTrigger.focusCount;
    expect(() => modal.update(null)).not.toThrow();
    expect(modal.isOpen()).toBe(false);
    expect(prevTrigger.focusCount).toBe(prevFocusCount + 1);

    modal.destroy();
    expect(activeDom.windowListeners).toHaveLength(0);
  });

  it('[RedTeam P2] traps Tab / Shift+Tab focus strictly within shrine cards + skipBtn, retains focus on re-render, and cleans up listener on destroy', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const offerA: ShrineOfferView = {
      shrineId: 'shrine-1-0',
      options: CONTENT_PACK.relics.slice(0, 3).map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        upside: r.upsideSummary,
        downside: r.downsideSummary,
        charges: null,
        active: true,
      })),
    };
    modal.update(offerA);
    const cardsA = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-shrine-card'),
    );
    const skipBtn = activeDom.host.findByClass('nc-shrine-skip-btn')!;
    expect(cardsA).toHaveLength(3);
    expect(activeDom.document.activeElement).toBe(cardsA[0]);

    // Shift+Tab on first card wraps cleanly to skipBtn
    const shiftWrap = activeDom.dispatchWindowKey('Tab', { shiftKey: true });
    expect(shiftWrap.defaultPrevented).toBe(true);
    expect(activeDom.document.activeElement).toBe(skipBtn);

    // Forward Tab on skipBtn wraps cleanly back to first card
    const fwdWrap = activeDom.dispatchWindowKey('Tab', { shiftKey: false });
    expect(fwdWrap.defaultPrevented).toBe(true);
    expect(activeDom.document.activeElement).toBe(cardsA[0]);

    // Focus escaping outside modal is pulled back inside on Tab / Shift+Tab
    const externalEl = new FakeElement('button');
    externalEl.focus();
    const pullInFwd = activeDom.dispatchWindowKey('Tab', { shiftKey: false });
    expect(pullInFwd.defaultPrevented).toBe(true);
    expect(activeDom.document.activeElement).toBe(cardsA[0]);

    externalEl.focus();
    const pullInRev = activeDom.dispatchWindowKey('Tab', { shiftKey: true });
    expect(pullInRev.defaultPrevented).toBe(true);
    expect(activeDom.document.activeElement).toBe(skipBtn);

    // Re-rendering cards while open retains focus inside the newly rendered cards
    cardsA[1]!.focus();
    const offerB: ShrineOfferView = {
      shrineId: 'shrine-1-1',
      options: CONTENT_PACK.relics.slice(3, 6).map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        upside: r.upsideSummary,
        downside: r.downsideSummary,
        charges: null,
        active: true,
      })),
    };
    modal.update(offerB);
    const cardsB = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-shrine-card'),
    );
    expect(cardsB).toHaveLength(3);
    expect(activeDom.document.activeElement).toBe(cardsB[1]);

    // Destroy removes the window keydown listener cleanly
    modal.destroy();
    expect(activeDom.windowListeners).toHaveLength(0);
  });
});
