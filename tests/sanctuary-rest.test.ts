import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import {
  shouldIdleRedrawStage,
  shouldPreventStageKeyDefault,
} from '../src/scenes/sceneHelpers';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type RunState,
  type SanctuaryChoice,
  type SanctuaryNode,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import type { SanctuaryPromptView } from '../src/ui/viewModel';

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

function descendToFloor(
  initial: RunState,
  targetFloor: number,
): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onUnlockedStairs: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    state = step(onUnlockedStairs, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function positionAdjacentToSanctuary(state: RunState): {
  readonly positioned: RunState;
  readonly dir: Direction;
  readonly sanctuary: SanctuaryNode;
} {
  const sanctuary = state.dungeon.sanctuaries?.find((s) => !s.used);
  if (sanctuary === undefined) {
    throw new Error(`Expected an unused sanctuary on Floor ${String(state.floor)}`);
  }
  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const cand of offsets) {
    const px = sanctuary.pos.x + cand.dx;
    const py = sanctuary.pos.y + cand.dy;
    const tile = state.dungeon.tiles[py * state.dungeon.width + px];
    if (tile !== undefined && tile !== 'wall') {
      const positioned: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
        },
      };
      return { positioned, dir: cand.dir, sanctuary };
    }
  }
  throw new Error('Expected at least one walkable tile adjacent to sanctuary');
}

function stepOntoSanctuary(state: RunState): RunState {
  const { positioned, dir } = positionAdjacentToSanctuary(state);
  return step(deepFreeze(positioned), { type: 'move', dir }, CONTENT_PACK);
}

// ---------------------------------------------------------------------------
// Minimal headless DOM stub for mountSanctuaryModal tests
// ---------------------------------------------------------------------------
interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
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
  public tabIndex = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  public focusCount = 0;
  public isConnected = true;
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
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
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

  public blur(): void {}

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
    opts?: {
      readonly code?: string;
      readonly shiftKey?: boolean;
      readonly repeat?: boolean;
      readonly defaultPrevented?: boolean;
    },
  ) => { readonly defaultPrevented: boolean; readonly stopped: boolean };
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
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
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
        code: opts?.code ?? '',
        shiftKey: opts?.shiftKey ?? false,
        repeat: opts?.repeat ?? false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        defaultPrevented: opts?.defaultPrevented ?? false,
        stopped: false,
        preventDefault() {
          evt.defaultPrevented = true;
        },
        stopPropagation() {
          evt.stopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(evt);
        }
      }
      return { defaultPrevented: evt.defaultPrevented, stopped: evt.stopped };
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

describe('Interactive ◎ 憩息 Rest Sanctuary Tactical Choice Node (Track B)', () => {
  it('maintains 100% backward compatibility when sanctuaryMode is omitted or false and preserves runtime exports', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    const defaultRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const explicitFalseRun = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: false,
    });

    expect('sanctuaryMode' in defaultRun).toBe(false);
    expect('pendingSanctuaryId' in defaultRun).toBe(false);
    expect('sanctuaries' in defaultRun.dungeon).toBe(false);
    expect('sanctuaryMode' in explicitFalseRun).toBe(false);
    expect('pendingSanctuaryId' in explicitFalseRun).toBe(false);
    expect('sanctuaries' in explicitFalseRun.dungeon).toBe(false);
    expect(stateHash(defaultRun)).toBe(stateHash(explicitFalseRun));

    // Descending to Floor 2 without sanctuaryMode keeps sanctuaries omitted
    const f2Default = descendToFloor(defaultRun, 2);
    expect('sanctuaryMode' in f2Default).toBe(false);
    expect('pendingSanctuaryId' in f2Default).toBe(false);
    expect('sanctuaries' in f2Default.dungeon).toBe(false);

    // Restarting default run keeps sanctuaryMode omitted
    const restartedDefault = step(f2Default, { type: 'restart', seed: 112233 }, CONTENT_PACK);
    expect('sanctuaryMode' in restartedDefault).toBe(false);
    expect('sanctuaries' in restartedDefault.dungeon).toBe(false);
  });

  it('deterministically places 1 valid non-overlapping sanctuary on Floors 2-5 and [] on Floor 1 when sanctuaryMode is true', () => {
    const runA = createRun(424242, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
    });
    const runB = createRun(424242, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
    });

    expect(runA.sanctuaryMode).toBe(true);
    expect('pendingSanctuaryId' in runA).toBe(false);
    expect(runA.dungeon.sanctuaries).toEqual([]);
    expect(stateHash(runA)).toBe(stateHash(runB));

    // Check Floors 2..5 across multiple seeds
    for (const seed of [424242, 20261128, 777777]) {
      let sA = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        sanctuaryMode: true,
      });
      let sB = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
        maxFloors: 5,
        sanctuaryMode: true,
      });

      for (let f = 2; f <= 5; f += 1) {
        sA = descendToFloor(sA, f);
        sB = descendToFloor(sB, f);

        expect(sA.sanctuaryMode).toBe(true);
        expect(stateHash(sA)).toBe(stateHash(sB));
        expect(sA.dungeon.sanctuaries).toHaveLength(1);

        const node = sA.dungeon.sanctuaries![0]!;
        expect(node.id).toBe(`sanctuary_f${f}_0`);
        expect(node.used).toBe(false);

        const { width, height, tiles, playerPos, stairsPos, shrines, encounters } = sA.dungeon;
        expect(node.pos.x).toBeGreaterThanOrEqual(0);
        expect(node.pos.x).toBeLessThan(width);
        expect(node.pos.y).toBeGreaterThanOrEqual(0);
        expect(node.pos.y).toBeLessThan(height);
        expect(tiles[node.pos.y * width + node.pos.x]).not.toBe('wall');
        expect(node.pos).not.toEqual(playerPos);
        expect(node.pos).not.toEqual(stairsPos);
        for (const shrine of shrines) {
          expect(node.pos).not.toEqual(shrine.pos);
        }
        for (const enc of encounters) {
          expect(node.pos).not.toEqual(enc.pos);
        }
      }
    }
  });

  it('opens pendingSanctuaryId on move/interact and blocks move, wait, interact, descend, and switch_active with sanctuary_choice_pending', () => {
    const start = createRun(551199, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
    });
    const floor2 = descendToFloor(start, 2);
    const pending = deepFreeze(stepOntoSanctuary(floor2));
    const sanctuary = floor2.dungeon.sanctuaries![0]!;

    expect(pending.phase).toBe('explore');
    expect(pending.pendingSanctuaryId).toBe(sanctuary.id);
    expect(
      pending.lastEvents.some(
        (ev) =>
          ev.type === 'sanctuary_entered' &&
          ev.sanctuaryId === sanctuary.id &&
          ev.pos.x === sanctuary.pos.x &&
          ev.pos.y === sanctuary.pos.y,
      ),
    ).toBe(true);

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
      { type: 'wait' as const },
      { type: 'interact' as const },
      { type: 'descend' as const },
      { type: 'switch_active', memberIndex: 1 },
    ] as const;

    for (const input of blockedInputs) {
      const next = step(onStairsPending, input, CONTENT_PACK);
      expect(next.pendingSanctuaryId).toBe(sanctuary.id);
      expect(next.floor).toBe(onStairsPending.floor);
      expect(next.party.activeIndex).toBe(0);
      expect(next.dungeon.playerPos).toEqual(onStairsPending.dungeon.playerPos);
      expect(next.lastEvents).toEqual([
        {
          type: 'action_ignored',
          inputType: input.type,
          reason: 'sanctuary_choice_pending',
        },
      ]);
    }
  });

  it('resolves kindle (+45% living heal, 35% fainted revive, +10 hostility, used:true), meditate (-15 hostility clamped>=0, +15% living heal no revive, +1 charge clamped<=maxCharge, used:true), and leave (used:false, re-enterable via move & interact)', () => {
    const start = createRun(808080, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
    });
    const floor2Base = descendToFloor(start, 2);
    const m0 = floor2Base.party.members[0]!;
    const m1 = floor2Base.party.members[1]!;
    const m2 = floor2Base.party.members[2]!;

    const woundedFloor2: RunState = {
      ...floor2Base,
      floorHostility: 12,
      party: {
        ...floor2Base.party,
        members: [
          { ...m0, hp: 10, charge: 1 }, // wounded living
          { ...m1, hp: 0, charge: 0 }, // fainted
          { ...m2, hp: m2.maxHp, charge: m2.maxCharge }, // full HP & max charge
        ],
      },
    };

    const pending = deepFreeze(stepOntoSanctuary(woundedFloor2));
    const sanctuaryId = pending.pendingSanctuaryId!;

    // 1. KINDLE
    const afterKindle = step(pending, { type: 'choose_sanctuary', choice: 'kindle' }, CONTENT_PACK);
    expect('pendingSanctuaryId' in afterKindle).toBe(false);
    expect(afterKindle.floorHostility).toBe(22); // 12 + 10
    expect(afterKindle.dungeon.sanctuaries?.find((s) => s.id === sanctuaryId)?.used).toBe(true);

    const expectedM0Kindle = Math.min(m0.maxHp, 10 + Math.max(1, Math.floor((m0.maxHp * 45) / 100)));
    const expectedM1Revive = Math.min(m1.maxHp, Math.max(1, Math.floor((m1.maxHp * 35) / 100)));
    expect(afterKindle.party.members[0]!.hp).toBe(expectedM0Kindle);
    expect(afterKindle.party.members[1]!.hp).toBe(expectedM1Revive);
    expect(afterKindle.party.members[2]!.hp).toBe(m2.maxHp);

    const kindleHeals = afterKindle.lastEvents.filter((ev) => ev.type === 'heal_resolved');
    expect(kindleHeals).toHaveLength(2);
    expect(
      afterKindle.lastEvents.some(
        (ev) =>
          ev.type === 'sanctuary_resolved' &&
          ev.sanctuaryId === sanctuaryId &&
          ev.choice === 'kindle' &&
          ev.hostilityDelta === 10,
      ),
    ).toBe(true);

    // 2. MEDITATE (hostility 12 -> 0 => actual hostilityDelta = -12)
    const afterMeditate = step(
      pending,
      { type: 'choose_sanctuary', choice: 'meditate' },
      CONTENT_PACK,
    );
    expect('pendingSanctuaryId' in afterMeditate).toBe(false);
    expect(afterMeditate.floorHostility).toBe(0);
    expect(afterMeditate.dungeon.sanctuaries?.find((s) => s.id === sanctuaryId)?.used).toBe(true);

    const expectedM0Med = Math.min(m0.maxHp, 10 + Math.max(1, Math.floor((m0.maxHp * 15) / 100)));
    expect(afterMeditate.party.members[0]!.hp).toBe(expectedM0Med);
    expect(afterMeditate.party.members[0]!.charge).toBe(2); // 1 + 1
    expect(afterMeditate.party.members[1]!.hp).toBe(0); // fainted NOT revived
    expect(afterMeditate.party.members[1]!.charge).toBe(0); // fainted gains no charge
    expect(afterMeditate.party.members[2]!.hp).toBe(m2.maxHp);
    expect(afterMeditate.party.members[2]!.charge).toBe(m2.maxCharge); // clamped <= maxCharge

    const medHeals = afterMeditate.lastEvents.filter((ev) => ev.type === 'heal_resolved');
    expect(medHeals).toHaveLength(1);
    expect(
      afterMeditate.lastEvents.some(
        (ev) =>
          ev.type === 'sanctuary_resolved' &&
          ev.sanctuaryId === sanctuaryId &&
          ev.choice === 'meditate' &&
          ev.hostilityDelta === -12,
      ),
    ).toBe(true);

    // High hostility meditate reduces by full -15
    const highHostilityPending: RunState = deepFreeze({ ...pending, floorHostility: 25 });
    const afterHighMed = step(
      highHostilityPending,
      { type: 'choose_sanctuary', choice: 'meditate' },
      CONTENT_PACK,
    );
    expect(afterHighMed.floorHostility).toBe(10);
    expect(
      afterHighMed.lastEvents.some(
        (ev) => ev.type === 'sanctuary_resolved' && ev.hostilityDelta === -15,
      ),
    ).toBe(true);

    // 3. LEAVE keeps used: false so interact & re-entering both re-open it
    const afterLeave = step(pending, { type: 'choose_sanctuary', choice: 'leave' }, CONTENT_PACK);
    expect('pendingSanctuaryId' in afterLeave).toBe(false);
    expect(afterLeave.floorHostility).toBe(12);
    expect(afterLeave.party).toEqual(pending.party);
    expect(afterLeave.dungeon.sanctuaries?.find((s) => s.id === sanctuaryId)?.used).toBe(false);
    expect(afterLeave.lastEvents).toEqual([
      {
        type: 'sanctuary_resolved',
        sanctuaryId,
        choice: 'leave',
        hostilityDelta: 0,
      },
    ]);

    // Re-open via interact while standing on the sanctuary tile
    const reopenedByInteract = step(deepFreeze(afterLeave), { type: 'interact' }, CONTENT_PACK);
    expect(reopenedByInteract.pendingSanctuaryId).toBe(sanctuaryId);
    expect(reopenedByInteract.lastEvents.some((ev) => ev.type === 'sanctuary_entered')).toBe(true);

    // Re-open by stepping away and stepping back onto sanctuary
    const reopenedByStep = stepOntoSanctuary(afterLeave);
    expect(reopenedByStep.pendingSanctuaryId).toBe(sanctuaryId);

    // Used sanctuary cannot be re-opened by interact or stepping onto it
    const interactUsed = step(deepFreeze(afterKindle), { type: 'interact' }, CONTENT_PACK);
    expect('pendingSanctuaryId' in interactUsed).toBe(false);
    expect(interactUsed.lastEvents).toEqual([
      {
        type: 'interacted',
        floor: afterKindle.floor,
        pos: afterKindle.dungeon.playerPos,
      },
    ]);

    // Invalid choose_sanctuary calls (no pending sanctuary or invalid choice) are safely ignored
    const noPendingRes = step(
      deepFreeze(afterKindle),
      { type: 'choose_sanctuary', choice: 'kindle' },
      CONTENT_PACK,
    );
    expect(noPendingRes.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_sanctuary',
        reason: 'no_pending_sanctuary',
      },
    ]);
    const badChoiceRes = step(
      pending,
      { type: 'choose_sanctuary', choice: 'bogus' as unknown as SanctuaryChoice },
      CONTENT_PACK,
    );
    expect(badChoiceRes.pendingSanctuaryId).toBe(sanctuaryId);
    expect(badChoiceRes.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'choose_sanctuary',
        reason: 'invalid_sanctuary_choice',
      },
    ]);

    // Unresolved encounter standing on a sanctuary tile still triggers battle cleanly (not sanctuary modal)
    const adj = positionAdjacentToSanctuary(afterLeave);
    const enc0 = afterLeave.dungeon.encounters[0];
    if (enc0 !== undefined) {
      const occupiedByEncounter: RunState = deepFreeze({
        ...adj.positioned,
        dungeon: {
          ...adj.positioned.dungeon,
          encounters: [
            { ...enc0, pos: { ...adj.sanctuary.pos }, resolved: false },
            ...adj.positioned.dungeon.encounters.slice(1),
          ],
        },
      });
      const bumpedBattle = step(occupiedByEncounter, { type: 'move', dir: adj.dir }, CONTENT_PACK);
      expect(bumpedBattle.phase).toBe('battle');
      expect('pendingSanctuaryId' in bumpedBattle).toBe(false);
    }

    // Restart while pending clears pendingSanctuaryId and preserves sanctuaryMode: true
    const restarted = step(pending, { type: 'restart', seed: 991122 }, CONTENT_PACK);
    expect(restarted.sanctuaryMode).toBe(true);
    expect('pendingSanctuaryId' in restarted).toBe(false);
    expect(restarted.dungeon.sanctuaries).toEqual([]);
  });

  it('never crashes when party.members is empty across kindle, meditate, and leave', () => {
    const start = createRun(314159, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
    });
    const floor2 = descendToFloor(start, 2);
    const pending = stepOntoSanctuary(floor2);
    const emptyPartyPending: RunState = deepFreeze({
      ...pending,
      floorHostility: 20,
      party: {
        ...pending.party,
        members: [],
        activeIndex: 0,
      },
    });

    for (const choice of ['kindle', 'meditate', 'leave'] as const) {
      expect(() => step(emptyPartyPending, { type: 'choose_sanctuary', choice }, CONTENT_PACK)).not.toThrow();
      const res = step(emptyPartyPending, { type: 'choose_sanctuary', choice }, CONTENT_PACK);
      expect('pendingSanctuaryId' in res).toBe(false);
      expect(res.party.members).toEqual([]);
      expect(res.phase).toBe('gameover');
      expect(res.stats.deathCause).toBe('party_defeated');
      expect(res.lastEvents).toEqual([{ type: 'phase_changed', from: 'explore', to: 'gameover' }]);
    }
  });

  it('round-trips sanctuary saves and rejects corrupted sanctuaryMode, sanctuaries, and pendingSanctuaryId states', () => {
    const storage = createMemoryStorage();
    const start = createRun(606060, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
    });
    const floor2 = descendToFloor(start, 2);
    const pending = stepOntoSanctuary(floor2);

    // 1. Mid-sanctuary pending round-trip
    expect(saveRunState(pending, storage).ok).toBe(true);
    const loadedPending = loadRunSave(storage);
    expect(loadedPending.status).toBe('ok');
    if (loadedPending.status === 'ok') {
      expect(loadedPending.data.state.sanctuaryMode).toBe(true);
      expect(loadedPending.data.state.pendingSanctuaryId).toBe(pending.pendingSanctuaryId);
      expect(stateHash(loadedPending.data.state)).toBe(stateHash(pending));
    }

    // 2. Post-meditate round-trip (validates negative hostilityDelta in sanctuary_resolved event!)
    const resolved = step(
      { ...pending, floorHostility: 20 },
      { type: 'choose_sanctuary', choice: 'meditate' },
      CONTENT_PACK,
    );
    expect(saveRunState(resolved, storage).ok).toBe(true);
    const loadedResolved = loadRunSave(storage);
    expect(loadedResolved.status).toBe('ok');
    if (loadedResolved.status === 'ok') {
      expect(stateHash(loadedResolved.data.state)).toBe(stateHash(resolved));
    }

    // 3. Corrupted payloads rejected cleanly
    const writeTampered = (mutated: unknown): ReturnType<typeof loadRunSave> => {
      const castState = mutated as RunState;
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1000,
          stateHash: stateHash(castState),
          state: castState,
        }),
      );
      return loadRunSave(storage);
    };

    // Find a guaranteed wall tile for wall-pos rejection test
    let wallPos = { x: 0, y: 0 };
    for (let y = 0; y < pending.dungeon.height; y += 1) {
      for (let x = 0; x < pending.dungeon.width; x += 1) {
        if (pending.dungeon.tiles[y * pending.dungeon.width + x] === 'wall') {
          wallPos = { x, y };
          break;
        }
      }
    }

    const sanctuary0 = pending.dungeon.sanctuaries![0]!;
    const badCases: readonly { readonly label: string; readonly state: unknown }[] = [
      {
        label: 'non-boolean sanctuaryMode',
        state: { ...pending, sanctuaryMode: 'true' },
      },
      {
        label: 'pendingSanctuaryId on used sanctuary',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            sanctuaries: [{ ...sanctuary0, used: true }],
          },
        },
      },
      {
        label: 'pendingSanctuaryId pointing to non-existent ID',
        state: {
          ...pending,
          pendingSanctuaryId: 'sanctuary_phantom_99',
        },
      },
      {
        label: 'pendingSanctuaryId with sanctuaryMode: false',
        state: {
          ...pending,
          sanctuaryMode: false,
        },
      },
      {
        label: 'dungeon.sanctuaries present when sanctuaryMode omitted',
        state: (() => {
          const { sanctuaryMode: _omitted, pendingSanctuaryId: _p, ...rest } = pending;
          return rest;
        })(),
      },
      {
        label: 'pendingSanctuaryId outside explore phase (victory)',
        state: {
          ...pending,
          phase: 'victory',
          battle: null,
        },
      },
      {
        label: 'duplicate sanctuary IDs',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            sanctuaries: [sanctuary0, { ...sanctuary0 }],
          },
        },
      },
      {
        label: 'out-of-bounds sanctuary pos',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            sanctuaries: [{ ...sanctuary0, pos: { x: 999, y: 999 } }],
          },
        },
      },
      {
        label: 'wall sanctuary pos',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            sanctuaries: [{ ...sanctuary0, pos: wallPos }],
          },
        },
      },
    ];

    for (const tc of badCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('projects unused sanctuary onto minimap marker="sanctuary", projects SanctuaryPromptView & whispers in liveAdapter, and drops marker once used', () => {
    const start = createRun(707070, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
    });
    const floor2 = descendToFloor(start, 2);
    const sanctuary = floor2.dungeon.sanctuaries![0]!;

    const vmBefore = projectRunStateToViewModel(floor2, { content: CONTENT_PACK });
    expect(vmBefore.sanctuaryPrompt ?? null).toBeNull();
    const cellBefore = vmBefore.dungeon.cells.find(
      (c) => c.x === sanctuary.pos.x && c.y === sanctuary.pos.y,
    );
    expect(cellBefore?.marker).toBe('sanctuary');

    const woundedFloor2: RunState = {
      ...floor2,
      floorHostility: 18,
      party: {
        ...floor2.party,
        members: [
          { ...floor2.party.members[0]!, hp: 12 },
          { ...floor2.party.members[1]!, hp: 0 },
        ],
      },
    };
    const pending = stepOntoSanctuary(woundedFloor2);
    const vmPending = projectRunStateToViewModel(pending, { content: CONTENT_PACK });
    expect(vmPending.sanctuaryPrompt).toBeDefined();
    expect(vmPending.sanctuaryPrompt?.sanctuaryId).toBe(sanctuary.id);
    expect(vmPending.sanctuaryPrompt?.floorHostility).toBe(18);
    expect(vmPending.sanctuaryPrompt?.livingCount).toBe(1);
    expect(vmPending.sanctuaryPrompt?.faintedCount).toBe(1);
    expect(vmPending.sanctuaryPrompt?.kindleHostilityDelta).toBe(10);
    expect(vmPending.sanctuaryPrompt?.meditateActualHostilityDelta).toBe(-15);
    expect(vmPending.latestEventLine).toContain('憩息');

    const resolved = step(pending, { type: 'choose_sanctuary', choice: 'kindle' }, CONTENT_PACK);
    const vmResolved = projectRunStateToViewModel(resolved, { content: CONTENT_PACK });
    expect(vmResolved.sanctuaryPrompt ?? null).toBeNull();
    const cellAfter = vmResolved.dungeon.cells.find(
      (c) => c.x === sanctuary.pos.x && c.y === sanctuary.pos.y,
    );
    expect(cellAfter?.marker).not.toBe('sanctuary');
    expect(vmResolved.latestEventLine).toContain('燃灯疗伤');
  });

  it('mounts SanctuaryModal headlessly (including undefined HTMLElement), handles focus trap Tab/Shift+Tab, [1]/[2]/[0]/[Esc] hotkeys, zero leaked listeners, reduced-motion CSS & originality redline', () => {
    const samplePrompt: SanctuaryPromptView = {
      sanctuaryId: 'sanctuary_f2_0',
      floor: 2,
      floorHostility: 18,
      livingCount: 2,
      faintedCount: 1,
      partyCount: 3,
      kindleLivingHealPct: 45,
      kindleRevivePct: 35,
      kindleHostilityDelta: 10,
      kindleTotalHeal: 74,
      meditateHostilityRelief: 15,
      meditateActualHostilityDelta: -15,
      meditateLivingHealPct: 15,
      meditateTotalHeal: 22,
      meditateChargeGain: 1,
    };

    // 1. Works when globalThis.HTMLElement is undefined
    activeDom = installFakeDom({ omitHtmlElement: true });
    expect(typeof (globalThis as { HTMLElement?: unknown }).HTMLElement).toBe('undefined');
    const prevTrigger = new FakeElement('button');
    prevTrigger.focus();
    const choicesHeadless: SanctuaryChoice[] = [];
    const headlessModal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => choicesHeadless.push(c),
    });
    expect(() => headlessModal.update(samplePrompt)).not.toThrow();
    expect(headlessModal.isOpen()).toBe(true);
    const focusBeforeClose = prevTrigger.focusCount;
    expect(() => headlessModal.update(null)).not.toThrow();
    expect(headlessModal.isOpen()).toBe(false);
    expect(prevTrigger.focusCount).toBe(focusBeforeClose + 1);
    headlessModal.destroy();
    expect(activeDom.windowListeners).toHaveLength(0);
    activeDom.restore();

    // 2. Full keyboard hotkeys [1]/[2]/[0]/[S]/[Esc], click & Tab/Shift+Tab focus trap
    activeDom = installFakeDom();
    const onChoose = vi.fn();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, { onChoose });
    modal.update(samplePrompt);
    expect(modal.isOpen()).toBe(true);

    const cards = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-sanctuary-card'),
    );
    const leaveBtn = activeDom.host.findByClass('nc-sanctuary-leave-btn')!;
    expect(cards).toHaveLength(2);
    expect(leaveBtn).not.toBeNull();
    expect(activeDom.document.activeElement).toBe(cards[0]);

    // Shift+Tab from first card wraps to leaveBtn; Tab from leaveBtn wraps back to first card
    const shiftWrap = activeDom.dispatchWindowKey('Tab', { code: 'Tab', shiftKey: true });
    expect(shiftWrap.defaultPrevented).toBe(true);
    expect(activeDom.document.activeElement).toBe(leaveBtn);

    const fwdWrap = activeDom.dispatchWindowKey('Tab', { code: 'Tab', shiftKey: false });
    expect(fwdWrap.defaultPrevented).toBe(true);
    expect(activeDom.document.activeElement).toBe(cards[0]);

    // Hotkeys [1], [2], [0], [S], [Esc] and direct button clicks
    const k1 = activeDom.dispatchWindowKey('1', { code: 'Digit1' });
    expect(k1.defaultPrevented).toBe(true);
    const k2 = activeDom.dispatchWindowKey('2', { code: 'Digit2' });
    expect(k2.defaultPrevented).toBe(true);
    const k0 = activeDom.dispatchWindowKey('0', { code: 'Digit0' });
    expect(k0.defaultPrevented).toBe(true);
    const ks = activeDom.dispatchWindowKey('s', { code: 'KeyS' });
    expect(ks.defaultPrevented).toBe(true);
    const kesc = activeDom.dispatchWindowKey('Escape', { code: 'Escape' });
    expect(kesc.defaultPrevented).toBe(true);
    cards[0]!.dispatch('click');
    cards[1]!.dispatch('click');
    leaveBtn.dispatch('click');

    expect(onChoose.mock.calls.map((c) => c[0])).toEqual([
      'kindle',
      'meditate',
      'leave',
      'leave',
      'leave',
      'kindle',
      'meditate',
      'leave',
    ]);

    // Clean destroy leaves 0 DOM nodes & 0 leaked window/element listeners
    const allButtonsBeforeDestroy = activeDom.host.findAll((el) => el.tagName === 'BUTTON');
    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.host.children).toHaveLength(0);
    expect(activeDom.windowListeners).toHaveLength(0);
    for (const btn of allButtonsBeforeDestroy) {
      expect(btn.listeners).toHaveLength(0);
    }

    // 3. sceneHelpers sanctuaryOpen gating
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: false,
        codexOpen: false,
        settlementOpen: false,
        sanctuaryOpen: true,
        reducedMotion: false,
        frameAccumSec: 1.0,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);
    expect(
      shouldPreventStageKeyDefault('Space', {
        codexOpen: false,
        settlementOpen: false,
        sanctuaryOpen: true,
        isInteractiveTarget: true,
      }),
    ).toBe(false);

    // 4. Reduced-motion CSS & originality redline
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    expect(css).toContain('[data-nc-motion="reduced"] .nc-sanctuary-modal');
    expect(css).toContain('.nc-motion--reduced .nc-sanctuary-card');
    const rmMatch = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(rmMatch).not.toBeNull();
    expect(rmMatch?.[1]).toContain(
      ':not([data-nc-motion="full"]):not(.nc-motion--full) > .nc-sanctuary-backdrop .nc-sanctuary-modal',
    );
    expect(rmMatch?.[1]).toContain(
      ':not([data-nc-motion="full"]):not(.nc-motion--full) > .nc-sanctuary-backdrop .nc-sanctuary-card',
    );

    const filesToScan = [
      'src/ui/sanctuaryModal.ts',
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/styles.css',
      'src/scenes/ExploreScene.ts',
    ];
    for (const rel of filesToScan) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(content), `Originality check failed for ${rel}`).toBeNull();
    }
  });
});
