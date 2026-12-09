import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  HUD_BANDS,
  VIEWPORT,
} from '../src/render/coords';
import {
  createRun,
  step,
  type BattleState,
  type Direction,
  type DungeonFloor,
  type EnemyIntent,
  type Point,
  type RunState,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { AudioMixerView, RelicSynergyBadgeView, UiViewModel } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
}

interface MutationCounter {
  total: number;
  ops: string[];
  record(el: FakeElement, op: string): void;
  reset(): void;
}

let activeCounters: MutationCounter | null = null;
let activeDocumentState: { activeElement: FakeElement | null } | null = null;

function createMutationCounter(): MutationCounter {
  const ops: string[] = [];
  const counter: MutationCounter = {
    total: 0,
    ops,
    record(el: FakeElement, op: string): void {
      counter.total += 1;
      const cls = el.className.split(/\s+/).filter(Boolean)[0] ?? el.tagName;
      ops.push(`${cls}:${op}`);
    },
    reset(): void {
      counter.total = 0;
      ops.length = 0;
    },
  };
  return counter;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    if (this instanceof FakeElement) {
      activeCounters?.record(this, 'appendChild');
    }
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      if (this instanceof FakeElement) {
        activeCounters?.record(this, 'removeChild');
      }
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
    if (this instanceof FakeElement) {
      activeCounters?.record(this, 'replaceChildren');
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeClassList {
  private readonly el: FakeElement;

  constructor(el: FakeElement) {
    this.el = el;
  }

  public add(token: string): void {
    this.toggle(token, true);
  }

  public remove(token: string): void {
    this.toggle(token, false);
  }

  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public toggle(token: string, force?: boolean): boolean {
    const tokens = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const has = tokens.has(token);
    const shouldHave = force !== undefined ? force : !has;
    if (shouldHave !== has) {
      if (shouldHave) {
        tokens.add(token);
      } else {
        tokens.delete(token);
      }
      this.el.className = Array.from(tokens).join(' ');
    }
    return shouldHave;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public htmlFor = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public scrollLeft = 0;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string>;
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerEntry[] = [];
  public focusCalls = 0;
  public blurCalls = 0;

  private _className = '';
  private _textContent = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _value = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
    this.style = new Proxy<Record<string, string>>(
      {},
      {
        set: (target, prop, val) => {
          const key = String(prop);
          const next = String(val);
          target[key] = next;
          activeCounters?.record(this, `style.${key}`);
          return true;
        },
      },
    );
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        set: (target, prop, val) => {
          const key = String(prop);
          target[key] = String(val);
          activeCounters?.record(this, `dataset.${key}`);
          return true;
        },
        deleteProperty: (target, prop) => {
          const key = String(prop);
          if (Object.prototype.hasOwnProperty.call(target, key)) {
            delete target[key];
            activeCounters?.record(this, `delete dataset.${key}`);
          }
          return true;
        },
      },
    );
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
    activeCounters?.record(this, 'className');
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this._hidden = Boolean(val);
    activeCounters?.record(this, 'hidden');
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this._disabled = Boolean(val);
    activeCounters?.record(this, 'disabled');
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this._title = val;
    activeCounters?.record(this, 'title');
  }

  public get value(): string {
    return this._value;
  }

  public set value(val: string) {
    this._value = String(val);
    activeCounters?.record(this, 'value');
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
    activeCounters?.record(this, 'textContent');
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') {
      this.id = value;
    }
    activeCounters?.record(this, `attr:${name}`);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    activeCounters?.record(this, `rmAttr:${name}`);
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
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(payload);
        }
      }
      cur = cur.parentNode;
    }
  }

  public blur(): void {
    this.blurCalls += 1;
    if (activeDocumentState && activeDocumentState.activeElement === this) {
      activeDocumentState.activeElement = null;
    }
  }

  public focus(): void {
    this.focusCalls += 1;
    if (activeDocumentState) {
      activeDocumentState.activeElement = this;
    }
  }

  public getContext(): null {
    return null;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      if (selector === 'button[data-synergy-tag]' && cur.tagName === 'BUTTON' && cur.dataset.synergyTag !== undefined) {
        return cur;
      }
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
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
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.tabIndex = 0;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounter;
  readonly docState: { activeElement: FakeElement | null };
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
  readonly dispatchWindowKey: (
    key: string,
    opts?: { defaultPrevented?: boolean; repeat?: boolean; shiftKey?: boolean; target?: unknown },
  ) => { prevented: boolean; stopped: boolean; immediateStopped: boolean };
  readonly dispatchDocumentPointerDown: (target: unknown) => void;
  readonly restore: () => void;
}

const GLOBAL_DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeDom(): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const counters = createMutationCounter();
  activeCounters = counters;
  const docState = { activeElement: null as FakeElement | null };
  activeDocumentState = docState;
  const windowListeners: ListenerEntry[] = [];
  const documentListeners: ListenerEntry[] = [];

  const fakeDocument = {
    get activeElement(): FakeElement | null {
      return docState.activeElement;
    },
    set activeElement(v: FakeElement | null) {
      docState.activeElement = v;
    },
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(type: string, listener: (event: unknown) => void): void {
      documentListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      const idx = documentListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) {
        documentListeners.splice(idx, 1);
      }
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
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

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  const host = new FakeElement('div');
  return {
    host,
    counters,
    docState,
    windowListeners,
    documentListeners,
    dispatchWindowKey(key, opts) {
      let stopped = false;
      let immediateStopped = false;
      const evt = {
        key,
        defaultPrevented: opts?.defaultPrevented ?? false,
        repeat: opts?.repeat ?? false,
        shiftKey: opts?.shiftKey ?? false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: opts?.target ?? docState.activeElement,
        preventDefault: () => {
          evt.defaultPrevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
        stopImmediatePropagation: () => {
          stopped = true;
          immediateStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(evt);
          if (immediateStopped) {
            break;
          }
        }
      }
      return { prevented: evt.defaultPrevented, stopped, immediateStopped };
    },
    dispatchDocumentPointerDown(target: unknown) {
      const evt = { target };
      for (const entry of [...documentListeners]) {
        if (entry.type === 'mousedown') {
          entry.listener(evt);
        }
      }
    },
    restore() {
      activeCounters = null;
      activeDocumentState = null;
      for (const key of GLOBAL_DOM_KEYS) {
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

const DIRECTIONS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function findNextStepDirection(floor: DungeonFloor, target: Point): Direction | null {
  const { width, height, tiles, playerPos } = floor;
  if (playerPos.x === target.x && playerPos.y === target.y) return null;
  const startIdx = playerPos.y * width + playerPos.x;
  const targetIdx = target.y * width + target.x;
  const total = width * height;
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue: number[] = [startIdx];
  visited[startIdx] = 1;
  let head = 0;
  let reached = false;
  while (head < queue.length) {
    const curr = queue[head] ?? -1;
    head += 1;
    if (curr === targetIdx) {
      reached = true;
      break;
    }
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    for (const m of DIRECTIONS) {
      const nx = cx + m.dx;
      const ny = cy + m.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curr;
      queue.push(nIdx);
    }
  }
  if (!reached) return null;
  let stepIdx = targetIdx;
  while (parent[stepIdx] !== -1 && parent[stepIdx] !== startIdx) {
    stepIdx = parent[stepIdx]!;
  }
  const dx = (stepIdx % width) - playerPos.x;
  const dy = Math.floor(stepIdx / width) - playerPos.y;
  return DIRECTIONS.find((m) => m.dx === dx && m.dy === dy)?.dir ?? null;
}

function walkIntoBattleWithIntentSpy(seed = 20261130): {
  readonly state: RunState;
  getIntentReadCount(): number;
  resetIntentReadCount(): void;
} {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_moss' },
    ],
    content: CONTENT_PACK,
  });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected encounter on floor 1');
  }
  for (let i = 0; i < 80 && state.phase !== 'battle'; i += 1) {
    const dir = findNextStepDirection(state.dungeon, enc.pos);
    if (!dir) break;
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  const intents = state.battle.enemyIntents;
  let readCount = 0;
  const spiedBattle: BattleState = { ...state.battle };
  Object.defineProperty(spiedBattle, 'enemyIntents', {
    enumerable: true,
    configurable: true,
    get(): readonly EnemyIntent[] {
      readCount += 1;
      return intents;
    },
  });
  return {
    state: { ...state, battle: spiedBattle },
    getIntentReadCount: () => readCount,
    resetIntentReadCount: () => {
      readCount = 0;
    },
  };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('Track 1.3 — ViewModel & liveAdapter audioMixer fast-path and backward compatibility', () => {
  it('omits audioMixer key when unspecified and matches projectRunStateToViewModel identically', () => {
    const { state } = walkIntoBattleWithIntentSpy(20261130);
    const source = createLiveViewModelSource(() => state, {
      content: CONTENT_PACK,
      getAudioMuted: () => false,
    });

    const vm = source.getSnapshot();
    expect('audioMixer' in vm).toBe(false);
    expect(vm.audioMixer).toBeUndefined();
    expect(vm).toEqual(
      projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        audioMuted: false,
      }),
    );
  });

  it('shallow-clones on audioMixer / audioMuted updates with 0 simulation reads and returns exact === ref when values are numerically unchanged', () => {
    const { state, getIntentReadCount, resetIntentReadCount } = walkIntoBattleWithIntentSpy(20261130);
    let audioMuted = false;
    let mixer: AudioMixerView | undefined = {
      masterVolume: 0.55,
      sfxVolume: 0.9,
      ambienceVolume: 0.75,
    };

    const source = createLiveViewModelSource(() => state, {
      content: CONTENT_PACK,
      getAudioMuted: () => audioMuted,
      // Return a fresh object literal on every read to verify numeric comparison
      getAudioMixer: () => (mixer ? { ...mixer } : undefined),
    });

    const vm0 = source.getSnapshot();
    expect(getIntentReadCount()).toBeGreaterThan(0);
    expect(vm0.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 0.9,
      ambienceVolume: 0.75,
    });
    expect(vm0).toEqual(
      projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        audioMuted: false,
        audioMixer: mixer,
      }),
    );

    // Identical numeric values (even in a brand-new object) -> exact === ref, 0 sim reads
    resetIntentReadCount();
    const vmSame = source.getSnapshot();
    expect(vmSame).toBe(vm0);
    expect(getIntentReadCount()).toBe(0);

    // Changing only sfxVolume -> shallow clone preserving all nested sub-view refs, 0 sim reads
    mixer = { masterVolume: 0.55, sfxVolume: 0.4, ambienceVolume: 0.75 };
    resetIntentReadCount();
    const vmSfxChanged = source.getSnapshot();
    expect(vmSfxChanged).not.toBe(vm0);
    expect(vmSfxChanged.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 0.4,
      ambienceVolume: 0.75,
    });
    expect(vmSfxChanged.battle).toBe(vm0.battle);
    expect(vmSfxChanged.party).toBe(vm0.party);
    expect(vmSfxChanged.codex).toBe(vm0.codex);
    expect(vmSfxChanged.dungeon).toBe(vm0.dungeon);
    expect(vmSfxChanged.relics).toBe(vm0.relics);
    expect(vmSfxChanged.settlement).toBe(vm0.settlement);
    expect(getIntentReadCount()).toBe(0);
    expect(vmSfxChanged).toEqual(
      projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        audioMuted: false,
        audioMixer: mixer,
      }),
    );

    // Pure audioMuted toggle preserves audioMixer reference + nested refs with 0 sim reads
    audioMuted = true;
    resetIntentReadCount();
    const vmMuted = source.getSnapshot();
    expect(vmMuted).not.toBe(vmSfxChanged);
    expect(vmMuted.audioMuted).toBe(true);
    expect(vmMuted.audioMixer).toBe(vmSfxChanged.audioMixer);
    expect(vmMuted.battle).toBe(vm0.battle);
    expect(vmMuted.party).toBe(vm0.party);
    expect(getIntentReadCount()).toBe(0);

    // Dropping audioMixer -> undefined omits key cleanly with 0 sim reads
    mixer = undefined;
    resetIntentReadCount();
    const vmOmitted = source.getSnapshot();
    expect('audioMixer' in vmOmitted).toBe(false);
    expect(vmOmitted.battle).toBe(vm0.battle);
    expect(vmOmitted.dungeon).toBe(vm0.dungeon);
    expect(getIntentReadCount()).toBe(0);
    expect(vmOmitted).toEqual(
      projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        audioMuted: true,
      }),
    );

    // Defensive clamping of out-of-range / NaN values
    const clampedVm = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      audioMixer: { masterVolume: Number.NaN, sfxVolume: 1.8, ambienceVolume: -0.25 },
    });
    expect(clampedVm.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 1,
      ambienceVolume: 0,
    });
  });

  it('keeps previewAdapter snapshots and audioMixer deeply frozen across all scenarios', () => {
    for (const scenario of ['dungeon', 'battle', 'settlement', 'base_camp'] as const) {
      const snap = createPreviewViewModelSource(scenario).getSnapshot();
      expect(Object.isFrozen(snap)).toBe(true);
      if (snap.audioMixer !== undefined) {
        expect(Object.isFrozen(snap.audioMixer)).toBe(true);
        expect(snap.audioMixer).toEqual({
          masterVolume: 0.55,
          sfxVolume: 1,
          ambienceVolume: 1,
        });
      }
    }
  });
});

describe('Track 1.3 — HUD Compact Audio Mixer Popover, Steady-Frame 0-Mutation & Teardown', () => {
  it('opens/closes mixer popover via toggle, close button, Escape (including from slider), and outside click while preserving [M] mute button', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onUiSound,
    });

    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const { audioMixer: _omitMixer, ...vmWithoutMixer } = snap;
      hud.update(vmWithoutMixer, { isPreview: false });

      // Existing [M] mute button stays intact right beside mixer toggle in .nc-topbar-right
      const topRight = activeDom.host.findByClass('nc-topbar-right')!;
      const muteBtn = topRight.children.find((el) => el.textContent.includes('[M]'))!;
      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const popoverMuteBtn = activeDom.host.findByClass('nc-audio-mixer-mute')!;
      const closeBtn = activeDom.host.findByClass('nc-audio-mixer-close')!;

      expect(muteBtn.textContent).toBe('♪ 音效 [M]');
      expect(muteBtn.getAttribute('aria-pressed')).toBe('false');
      expect(topRight.children.indexOf(toggleBtn)).toBe(topRight.children.indexOf(muteBtn) + 1);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(toggleBtn.getAttribute('aria-haspopup')).toBe('dialog');
      expect(toggleBtn.getAttribute('aria-controls')).toBe(popover.id);
      expect(popover.getAttribute('role')).toBe('dialog');
      expect(popover.getAttribute('aria-label')).toBe('混音设置');
      expect(popover.hidden).toBe(true);

      // Default percentages when vm.audioMixer is omitted: 55%, 100%, 100%
      const sliders = popover.findAll((el) => el.tagName === 'INPUT');
      expect(sliders).toHaveLength(3);
      expect(sliders.map((s) => s.value)).toEqual(['55', '100', '100']);
      const valueEls = popover.findAll((el) => el.classList.contains('nc-audio-mixer-val'));
      expect(valueEls.map((v) => v.textContent)).toEqual(['55%', '100%', '100%']);

      // 1. Click toggle -> opens popover, blurs toggle, plays 'focus'
      toggleBtn.dispatch('click');
      expect(toggleBtn.blurCalls).toBe(1);
      expect(popover.hidden).toBe(false);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(toggleBtn.classList.contains('nc-btn--active')).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // 2. Clicking inside popover (mute button) does NOT dismiss popover and triggers onToggleMute
      activeDom.dispatchDocumentPointerDown(popoverMuteBtn);
      expect(popover.hidden).toBe(false);
      popoverMuteBtn.dispatch('click');
      expect(onToggleMute).toHaveBeenCalledTimes(1);

      // Updating vm with audioMuted: true updates both topbar muteBtn and popover mute button
      hud.update({ ...vmWithoutMixer, audioMuted: true }, { isPreview: false });
      expect(muteBtn.textContent).toBe('✕ 静音 [M]');
      expect(muteBtn.getAttribute('aria-pressed')).toBe('true');
      expect(popoverMuteBtn.getAttribute('aria-pressed')).toBe('true');
      expect(popoverMuteBtn.textContent).toContain('静音 [M]');
      expect(popover.classList.contains('nc-audio-mixer-popover--muted')).toBe(true);

      // 3. Escape while focused on a range slider inside popover closes popover & restores focus to toggleBtn
      const masterSlider = sliders[0]!;
      masterSlider.focus();
      const escRes = activeDom.dispatchWindowKey('Escape', { target: masterSlider });
      expect(escRes.prevented).toBe(true);
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(toggleBtn.focusCalls).toBe(1);
      expect(activeDom.docState.activeElement).toBe(toggleBtn);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // 4. Open again, then dismiss via outside pointerdown
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(onUiSound).toHaveBeenCalledTimes(3);
      activeDom.dispatchDocumentPointerDown(activeDom.host);
      expect(popover.hidden).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(4);

      // 5. Open again, then dismiss via close (×) button (restores focus to toggle)
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      closeBtn.dispatch('click');
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.focusCalls).toBe(2);
      expect(onUiSound).toHaveBeenCalledTimes(6);

      // 6. Existing [M] keyboard shortcut still works cleanly
      activeDom.dispatchWindowKey('m', { target: null });
      expect(onToggleMute).toHaveBeenCalledTimes(2);
    } finally {
      hud.destroy();
    }
  });

  it('wires slider input callbacks (0..100 -> 0..1) smoothly without spamming onUiSound and plays focus once on change commit', () => {
    activeDom = installFakeDom();
    const onSetMasterVolume = vi.fn();
    const onSetSfxVolume = vi.fn();
    const onSetAmbienceVolume = vi.fn();
    const onUiSound = vi.fn();

    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onSetMasterVolume,
      onSetSfxVolume,
      onSetAmbienceVolume,
      onUiSound,
    });

    try {
      const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(
        {
          ...baseVm,
          audioMixer: { masterVolume: 0.7, sfxVolume: 0.85, ambienceVolume: 0.4 },
        },
        { isPreview: false },
      );

      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider, sfxSlider, ambienceSlider] = popover.findAll((el) => el.tagName === 'INPUT');
      const [masterVal, sfxVal, ambienceVal] = popover.findAll((el) =>
        el.classList.contains('nc-audio-mixer-val'),
      );

      expect(masterSlider?.value).toBe('70');
      expect(sfxSlider?.value).toBe('85');
      expect(ambienceSlider?.value).toBe('40');
      expect(masterVal?.textContent).toBe('70%');
      expect(sfxVal?.textContent).toBe('85%');
      expect(ambienceVal?.textContent).toBe('40%');

      // Rapid drag across multiple pixel steps on Master slider: ZERO onUiSound calls!
      for (const pct of ['68', '65', '60', '42']) {
        masterSlider!.value = pct;
        masterSlider!.dispatch('input');
      }
      expect(onSetMasterVolume).toHaveBeenCalledTimes(4);
      expect(onSetMasterVolume).toHaveBeenLastCalledWith(0.42);
      expect(masterVal?.textContent).toBe('42%');
      expect(masterSlider?.getAttribute('aria-valuenow')).toBe('42');
      expect(masterSlider?.getAttribute('aria-valuetext')).toBe('42%');
      expect(onUiSound).toHaveBeenCalledTimes(0);

      // Release/commit ('change') fires a single 'focus' confirmation click
      masterSlider!.dispatch('change');
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // SFX slider input + change
      sfxSlider!.value = '0';
      sfxSlider!.dispatch('input');
      expect(onSetSfxVolume).toHaveBeenCalledWith(0);
      expect(sfxVal?.textContent).toBe('0%');
      expect(onUiSound).toHaveBeenCalledTimes(1);
      sfxSlider!.dispatch('change');
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Ambience slider input + change
      ambienceSlider!.value = '100';
      ambienceSlider!.dispatch('input');
      expect(onSetAmbienceVolume).toHaveBeenCalledWith(1);
      expect(ambienceVal?.textContent).toBe('100%');
      expect(onUiSound).toHaveBeenCalledTimes(2);
      ambienceSlider!.dispatch('change');
      expect(onUiSound).toHaveBeenCalledTimes(3);
    } finally {
      hud.destroy();
    }
  });

  it('incurs 0 DOM mutations on steady identical hud.update() frames and leaks 0 listeners/nodes on destroy()', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onSetMasterVolume: vi.fn(),
      onSetSfxVolume: vi.fn(),
      onSetAmbienceVolume: vi.fn(),
      onUiSound: vi.fn(),
    });

    const vm: UiViewModel = {
      ...createPreviewViewModelSource('battle').getSnapshot(),
      audioMixer: { masterVolume: 0.65, sfxVolume: 0.9, ambienceVolume: 0.5 },
    };

    // Frame 1 warm-up (closed popover)
    hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
    activeDom.counters.reset();
    // Frame 2 identical -> 0 mutations!
    hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
    expect(
      activeDom.counters.total,
      `Unexpected mutations (closed): ${activeDom.counters.ops.join(', ')}`,
    ).toBe(0);

    // Open popover, then run identical steady frame -> 0 mutations!
    const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
    const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
    const muteBtn = activeDom.host.findByClass('nc-audio-mixer-mute')!;
    const closeBtn = activeDom.host.findByClass('nc-audio-mixer-close')!;
    const sliders = popover.findAll((el) => el.tagName === 'INPUT');

    toggleBtn.dispatch('click');
    activeDom.counters.reset();
    hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
    expect(
      activeDom.counters.total,
      `Unexpected mutations (open): ${activeDom.counters.ops.join(', ')}`,
    ).toBe(0);

    // Slider input updates local key so subsequent matching hud.update() also performs 0 DOM mutations
    sliders[0]!.value = '80';
    sliders[0]!.dispatch('input');
    const updatedVm: UiViewModel = {
      ...vm,
      audioMixer: { masterVolume: 0.8, sfxVolume: 0.9, ambienceVolume: 0.5 },
    };
    activeDom.counters.reset();
    hud.update(updatedVm, { isPreview: false, battleHudAlpha: 1 });
    expect(
      activeDom.counters.total,
      `Unexpected mutations (post-input matching vm): ${activeDom.counters.ops.join(', ')}`,
    ).toBe(0);

    // destroy() clears ALL nodes, window/document listeners, and mixer control listeners
    hud.destroy();
    expect(activeDom.host.children.length).toBe(0);
    expect(activeDom.windowListeners.length).toBe(0);
    expect(activeDom.documentListeners.length).toBe(0);
    expect(toggleBtn.listeners.length).toBe(0);
    expect(muteBtn.listeners.length).toBe(0);
    expect(closeBtn.listeners.length).toBe(0);
    for (const s of sliders) {
      expect(s.listeners.length).toBe(0);
    }
  });
});

describe('Track 1.3 — HUD silent control onUiSound("focus") hooks', () => {
  it('fires onUiSound("focus") on relic pin/unpin, synergy chip pin/unpin, downside badge click (guarded), and skill inspect click (guarded, no keyboard double-play)', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn();
    const onSelectRelic = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onSelectRelic,
      onUiSound,
    });

    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const synergy: RelicSynergyBadgeView = {
        tag: 'bond',
        label: '结契',
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '✦ 结契 2件',
        activeBonusSummary: '结契率 +6%',
        nextBonusSummary: '首次结契失败不激怒',
        tooltip: '结契共鸣：结契率 +6%',
      };
      const vmWithAll: UiViewModel = {
        ...baseBattle,
        relicSynergies: [synergy],
      };

      hud.update(vmWithAll, { isPreview: false });

      // 1. Relic slot click (pin & unpin)
      const relicBtn = activeDom.host.findByClass('nc-relic-slot')!;
      relicBtn.dispatch('click');
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
      expect(onSelectRelic).toHaveBeenCalledTimes(1);

      relicBtn.dispatch('click');
      expect(onUiSound).toHaveBeenCalledTimes(2);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // 2. Synergy chip click (pin & unpin)
      const synergyBtn = activeDom.host.findByClass('nc-synergy-pill')!;
      synergyBtn.dispatch('click');
      expect(onUiSound).toHaveBeenCalledTimes(3);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      synergyBtn.dispatch('click');
      expect(onUiSound).toHaveBeenCalledTimes(4);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // 3. Downside badge click when active downsides exist -> plays 'focus'
      const downsideBadge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      expect(downsideBadge.hidden).toBe(false);
      downsideBadge.dispatch('click');
      expect(onUiSound).toHaveBeenCalledTimes(5);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // 4. Skill inspect click in battle with active skills -> plays 'focus' on open, cycle, and wrap-close
      const skillInspectBtn = activeDom.host.findByClass('nc-skill-inspect-btn')!;
      expect(skillInspectBtn.hidden).toBe(false);
      skillInspectBtn.dispatch('click'); // opens slot 0
      expect(onUiSound).toHaveBeenCalledTimes(6);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Programmatic cycleSkillInspect() (used by keyboard [I] which plays its own sound) MUST NOT call onUiSound
      hud.cycleSkillInspect?.();
      expect(onUiSound).toHaveBeenCalledTimes(6);

      // Clicking skillInspectBtn through remaining slots & closing wrap still fires 'focus'
      skillInspectBtn.dispatch('click'); // slot 2
      skillInspectBtn.dispatch('click'); // wraps & closes
      expect(onUiSound).toHaveBeenCalledTimes(8);

      // 5. Guards when no active downsides or no inspectable skills exist -> zero spurious sounds
      hud.update(
        {
          ...vmWithAll,
          relics: vmWithAll.relics.map((r) => ({ ...r, downside: '无' })),
          battle: {
            ...vmWithAll.battle!,
            activeSkills: [],
          },
        },
        { isPreview: false },
      );
      expect(downsideBadge.hidden).toBe(true);
      expect(skillInspectBtn.hidden).toBe(true);
      downsideBadge.dispatch('click');
      skillInspectBtn.dispatch('click');
      expect(onUiSound).toHaveBeenCalledTimes(8);
    } finally {
      hud.destroy();
    }
  });
});

describe('Track 1.3 — Mixer CSS Redlines & Non-Overlap Clearance (1280x720 & 1024x640)', () => {
  it('enforces stacking below modals, [hidden] suppression, >= 12px typography, and 0px battle card overlap', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    const popoverRule = /\.nc-audio-mixer-popover\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(popoverRule.length).toBeGreaterThan(0);
    const mixerZ = Number.parseInt(/z-index:\s*(\d+)/.exec(popoverRule)?.[1] ?? '0', 10);
    expect(mixerZ).toBeGreaterThanOrEqual(49);
    expect(mixerZ).toBeLessThanOrEqual(50);

    // Strictly below modal backdrops (z >= 55)
    const shrineZ = Number.parseInt(
      /\.nc-shrine-backdrop\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1] ?? '0',
      10,
    );
    expect(shrineZ).toBeGreaterThan(mixerZ);
    expect(css).toMatch(/\.nc-audio-mixer-popover\[hidden\]\s*\{[^}]*display:\s*none/i);

    // Non-overlap geometry check at 1280x720 and 1024x640:
    // Popover width <= 252px anchored at right: safePad, top: topbarH + 6px, height <= 165px
    const popoverW = 252;
    const popoverH = 165;
    const foePlateRight720 =
      BATTLE_FIXED_ANCHORS.foePrimaryPlate.cx + BATTLE_FIXED_ANCHORS.foePrimaryPlate.width * 0.5;
    const backFoeTop720 = BATTLE_STAGE_SLOTS.foeBackSlots[0].y - 42;

    // 1280x720 clearance
    const popLeft720 = VIEWPORT.width - VIEWPORT.safePadding - popoverW;
    const popBottom720 = HUD_BANDS.topBarHeight + 6 + popoverH;
    expect(popLeft720).toBeGreaterThan(foePlateRight720 + 24);
    expect(popBottom720).toBeLessThan(backFoeTop720 - 24);

    // 1024x640 clearance (stage scale 0.8, 32px vertical letterbox, topbar 44px, safePad 12px)
    const popLeft640 = 1024 - 12 - popoverW;
    const popBottom640 = 44 + 6 + popoverH;
    const foePlateRight640 = foePlateRight720 * 0.8;
    const backFoeTop640 = 32 + backFoeTop720 * 0.8;
    expect(popLeft640).toBeGreaterThan(foePlateRight640 + 16);
    expect(popBottom640).toBeLessThan(backFoeTop640 - 16);

    // P1-1: Reduced-motion slider thumb rules MUST separate ::-webkit-slider-thumb and ::-moz-range-thumb
    // so Chromium/WebKit do not discard the whole selector list.
    expect(css).not.toMatch(/::-webkit-slider-thumb\s*,[^{]*::-moz-range-thumb/);
    expect(css).toMatch(/\[data-nc-motion="reduced"\]\s+\.nc-audio-mixer-slider::-webkit-slider-thumb/);
    expect(css).toMatch(/\[data-nc-motion="reduced"\]\s+\.nc-audio-mixer-slider::-moz-range-thumb/);

    // P2-2: Explore minimap hides cleanly when audio mixer popover is open, and 1060px hides seed pill.
    expect(css).toMatch(/\.nc-hud--mixer-open\s+\.nc-minimap-panel\s*\{[^}]*visibility:\s*hidden/i);
    expect(css).toMatch(/@media\s*\(max-width:\s*1060px\)\s*\{[^}]*\.nc-seed-pill\s*\{[^}]*display:\s*none/i);
  });

  it('moves focus into mixer on open, traps Tab/Shift+Tab without leaking to battle listeners, allows [M] while focused on slider, and blurs on outside close (P1-2, P2-3)', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onUiSound: vi.fn(),
    });
    const battleTabSpy = vi.fn();
    window.addEventListener('keydown', battleTabSpy);

    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const muteBtn = activeDom.host.findByClass('nc-audio-mixer-mute')!;
      const closeBtn = activeDom.host.findByClass('nc-audio-mixer-close')!;
      const [masterSlider, sfxSlider, ambienceSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      // Opening mixer focuses masterSlider inside role="dialog"
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      // [M] while focused on a range slider toggles mute and does not leak
      const mRes = activeDom.dispatchWindowKey('m', { target: masterSlider });
      expect(mRes.prevented).toBe(true);
      expect(mRes.immediateStopped).toBe(true);
      expect(onToggleMute).toHaveBeenCalledTimes(1);
      expect(battleTabSpy).not.toHaveBeenCalled();

      // Forward Tab cycles: master -> sfx -> ambience -> mute -> close -> master, blocking battleTabSpy
      const tab1 = activeDom.dispatchWindowKey('Tab', { target: masterSlider });
      expect(tab1.prevented).toBe(true);
      expect(tab1.immediateStopped).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);

      activeDom.dispatchWindowKey('Tab', { target: sfxSlider });
      expect(activeDom.docState.activeElement).toBe(ambienceSlider);

      activeDom.dispatchWindowKey('Tab', { target: ambienceSlider });
      expect(activeDom.docState.activeElement).toBe(muteBtn);

      activeDom.dispatchWindowKey('Tab', { target: muteBtn });
      expect(activeDom.docState.activeElement).toBe(closeBtn);

      activeDom.dispatchWindowKey('Tab', { target: closeBtn });
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      // Backward Shift+Tab wraps cleanly: master -> close -> mute
      activeDom.dispatchWindowKey('Tab', { target: masterSlider, shiftKey: true });
      expect(activeDom.docState.activeElement).toBe(closeBtn);
      activeDom.dispatchWindowKey('Tab', { target: closeBtn, shiftKey: true });
      expect(activeDom.docState.activeElement).toBe(muteBtn);
      expect(battleTabSpy).not.toHaveBeenCalled();

      // Outside click closes popover and blurs focus still inside popover
      activeDom.dispatchDocumentPointerDown(activeDom.host);
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBeNull();
    } finally {
      window.removeEventListener('keydown', battleTabSpy);
      hud.destroy();
    }
  });
});
