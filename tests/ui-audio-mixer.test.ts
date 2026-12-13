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
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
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

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    return [];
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
    opts?: {
      code?: string;
      defaultPrevented?: boolean;
      repeat?: boolean;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      altKey?: boolean;
      isComposing?: boolean;
      target?: unknown;
    },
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
        code: opts?.code,
        defaultPrevented: opts?.defaultPrevented ?? false,
        repeat: opts?.repeat ?? false,
        shiftKey: opts?.shiftKey ?? false,
        ctrlKey: opts?.ctrlKey ?? false,
        metaKey: opts?.metaKey ?? false,
        altKey: opts?.altKey ?? false,
        isComposing: opts?.isComposing ?? false,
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

describe('Audio Mixer Quality Audit Regressions (P1/P2 Fixes)', () => {
  it('Finding #1 (P1): auto-closes open mixer without focus theft on modals/settlement/base_camp/Codex and yields to higher visible dialogs', () => {
    activeDom = installFakeDom();
    let mixerHiddenWhenCodexOpened: boolean | null = null;
    const onOpenCodex = vi.fn(() => {
      const pop = activeDom?.host.findByClass('nc-audio-mixer-popover');
      mixerHiddenWhenCodexOpened = pop?.hidden ?? null;
    });
    const onToggleMute = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onOpenCodex,
      onToggleMute,
      onUiSound: vi.fn(),
    });

    try {
      const dungeonSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      const settlementSnap = createPreviewViewModelSource('settlement').getSnapshot();
      hud.update(dungeonSnap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const popoverMuteBtn = activeDom.host.findByClass('nc-audio-mixer-mute')!;
      const codexBtn = activeDom.host
        .findByClass('nc-topbar-right')!
        .children.find((el) => el.textContent.includes('[C]'))!;
      const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      const blockingCases: ReadonlyArray<{ readonly label: string; readonly vm: UiViewModel }> = [
        {
          label: 'shrineOffer',
          vm: {
            ...dungeonSnap,
            shrineOffer: { shrineId: 's1', options: [] },
          },
        },
        {
          label: 'sanctuaryPrompt',
          vm: {
            ...dungeonSnap,
            sanctuaryPrompt: {
              sanctuaryId: 'san1',
              floor: 1,
              floorHostility: 0,
              livingCount: 3,
              faintedCount: 0,
              partyCount: 3,
              kindleLivingHealPct: 40,
              kindleRevivePct: 30,
              kindleHostilityDelta: 10,
              kindleTotalHeal: 20,
              meditateHostilityRelief: 15,
              meditateActualHostilityDelta: -10,
              meditateLivingHealPct: 15,
              meditateTotalHeal: 10,
              meditateChargeGain: 1,
            },
          },
        },
        {
          label: 'pendingVault',
          vm: {
            ...dungeonSnap,
            pendingVault: {
              vaultId: 'v1',
              floor: 1,
              floorHostility: 10,
              plunderHostilityAfter: 22,
              alertRadius: 4,
              nearbyAlertableCount: 1,
              hasUnownedHighTierRelic: true,
              hasUnownedCommonRelic: true,
              plunderFallbackTotalHeal: 30,
              skimFallbackHeal: 15,
            },
          },
        },
        {
          label: 'altarOffer',
          vm: {
            ...dungeonSnap,
            altarOffer: {
              altarId: 'a1',
              floor: 1,
              kind: 'vitality_pact',
              hpCostPct: 20,
              livingCount: 3,
              totalHpSacrificed: 36,
              anyClampedToOneHp: false,
              memberPreviews: [],
              blessingHeadline: '命契增幅',
              blessingDetail: '全队最大生命提升',
            },
          },
        },
        {
          label: 'eliteTrialOffer',
          vm: {
            ...dungeonSnap,
            eliteTrialOffer: {
              eliteTrialId: 'e1',
              floor: 1,
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              title: '铁壁试炼',
              tag: '高危试炼',
              modifierHeadline: '敌方护盾强化',
              modifierDetail: '敌方开场附加护盾',
              rewardBadge: '稀有遗物',
              rewardHeadline: '启封稀有遗物',
              rewardDetail: '胜后择一启封',
              floorHostility: 15,
              livingCount: 3,
              partyCount: 3,
              isRareRelicOfferChoice: true,
              hasUnownedRelic: true,
              pactBonusPct: 15,
              victoryHealPct: 25,
              hostilityRelief: 10,
            },
          },
        },
        { label: 'settlement', vm: settlementSnap },
        { label: 'victory', vm: { ...dungeonSnap, phase: 'victory' } },
        { label: 'gameover', vm: { ...dungeonSnap, phase: 'gameover' } },
        { label: 'base_camp', vm: { ...dungeonSnap, phase: 'base_camp' } },
      ];

      for (const testCase of blockingCases) {
        hud.update(dungeonSnap, { isPreview: false });
        toggleBtn.dispatch('click');
        expect(popover.hidden, `${testCase.label}: should open before blocking update`).toBe(false);
        const focusCallsBefore = toggleBtn.focusCalls;

        hud.update(testCase.vm, { isPreview: false });
        expect(popover.hidden, `${testCase.label}: hud.update() must auto-close open mixer`).toBe(
          true,
        );
        expect(
          toggleBtn.focusCalls,
          `${testCase.label}: auto-close must not restoreFocus onto toggleBtn`,
        ).toBe(focusCallsBefore);
        expect(activeDom.docState.activeElement).toBeNull();

        // Steady frame while mixer stays closed MUST incur 0 DOM mutations
        activeDom.counters.reset();
        hud.update(testCase.vm, { isPreview: false });
        expect(
          activeDom.counters.total,
          `${testCase.label} steady closed frame mutated DOM: ${activeDom.counters.ops.join(', ')}`,
        ).toBe(0);
      }

      // Codex click closes mixer BEFORE calling onOpenCodex
      hud.update(dungeonSnap, { isPreview: false });
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      mixerHiddenWhenCodexOpened = null;
      codexBtn.dispatch('click');
      expect(onOpenCodex).toHaveBeenCalledTimes(1);
      expect(mixerHiddenWhenCodexOpened).toBe(true);
      expect(popover.hidden).toBe(true);

      // [C] hotkey closes mixer BEFORE calling onOpenCodex
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      popoverMuteBtn.focus();
      mixerHiddenWhenCodexOpened = null;
      const cRes = activeDom.dispatchWindowKey('c', { target: popoverMuteBtn });
      expect(cRes.prevented).toBe(true);
      expect(onOpenCodex).toHaveBeenCalledTimes(2);
      expect(mixerHiddenWhenCodexOpened).toBe(true);
      expect(popover.hidden).toBe(true);

      // Closed modal inside a hidden backdrop must NOT disable mixer Tab trapping
      const modalBackdrop = new FakeElement('div');
      modalBackdrop.hidden = true;
      const higherDialog = new FakeElement('div');
      higherDialog.setAttribute('role', 'dialog');
      const modalBtn = new FakeButtonElement();
      higherDialog.appendChild(modalBtn);
      modalBackdrop.appendChild(higherDialog);
      activeDom.host.appendChild(modalBackdrop);

      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(masterSlider);
      const tabWithHiddenSibling = activeDom.dispatchWindowKey('Tab', { target: masterSlider });
      expect(tabWithHiddenSibling.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);

      // Visible sibling [role="dialog"] (e.g., Pact-Replace or Codex mounted over HUD) must NEVER be hijacked
      modalBackdrop.hidden = false;
      modalBtn.focus();
      const tabWithVisibleSibling = activeDom.dispatchWindowKey('Tab', { target: modalBtn });
      expect(tabWithVisibleSibling.prevented).toBe(false);
      expect(tabWithVisibleSibling.immediateStopped).toBe(false);
      expect(activeDom.docState.activeElement).toBe(modalBtn);

      const escWithVisibleSibling = activeDom.dispatchWindowKey('Escape', { target: modalBtn });
      expect(escWithVisibleSibling.prevented).toBe(false);
      expect(escWithVisibleSibling.immediateStopped).toBe(false);
      expect(popover.hidden).toBe(false);

      const mWithVisibleSibling = activeDom.dispatchWindowKey('m', { target: modalBtn });
      expect(mWithVisibleSibling.prevented).toBe(false);
      expect(mWithVisibleSibling.immediateStopped).toBe(false);
      expect(mWithVisibleSibling.stopped).toBe(false);
      expect(onToggleMute).not.toHaveBeenCalled();

      const cWithVisibleSibling = activeDom.dispatchWindowKey('c', { target: modalBtn });
      expect(cWithVisibleSibling.prevented).toBe(false);
      expect(onOpenCodex).toHaveBeenCalledTimes(2);

      // Next hud.update() while another visible [role="dialog"] (e.g. Pact-Replace) is mounted also auto-closes mixer without stealing focus
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBe(modalBtn);
    } finally {
      hud.destroy();
    }
  });

  it('Finding #2 (P1): traps held Tab (event.repeat === true) inside mixer while still ignoring repeated Escape, [M], and [C]', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const onOpenCodex = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onOpenCodex,
      onUiSound: vi.fn(),
    });
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    try {
      hud.update(createPreviewViewModelSource('battle').getSnapshot(), { isPreview: false });
      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const popoverMuteBtn = activeDom.host.findByClass('nc-audio-mixer-mute')!;
      const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      toggleBtn.dispatch('click');
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      // Held Tab (repeat: true) MUST remain trapped inside mixer and block downstream listeners
      const repTab = activeDom.dispatchWindowKey('Tab', { repeat: true, target: masterSlider });
      expect(repTab.prevented).toBe(true);
      expect(repTab.immediateStopped).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);
      expect(downstreamSpy).not.toHaveBeenCalled();

      // Held Shift+Tab (repeat: true) MUST wrap/step backward cleanly
      const repShiftTab = activeDom.dispatchWindowKey('Tab', {
        repeat: true,
        shiftKey: true,
        target: sfxSlider,
      });
      expect(repShiftTab.prevented).toBe(true);
      expect(repShiftTab.immediateStopped).toBe(true);
      expect(activeDom.docState.activeElement).toBe(masterSlider);
      expect(downstreamSpy).not.toHaveBeenCalled();

      // Repeated Escape, [M], and [C] MUST remain ignored
      const repEsc = activeDom.dispatchWindowKey('Escape', { repeat: true, target: masterSlider });
      expect(repEsc.prevented).toBe(false);
      expect(popover.hidden).toBe(false);

      const repM = activeDom.dispatchWindowKey('m', { repeat: true, target: masterSlider });
      expect(repM.prevented).toBe(false);
      expect(onToggleMute).not.toHaveBeenCalled();

      popoverMuteBtn.focus();
      const repC = activeDom.dispatchWindowKey('c', { repeat: true, target: popoverMuteBtn });
      expect(repC.prevented).toBe(false);
      expect(onOpenCodex).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', downstreamSpy);
      hud.destroy();
    }
  });

  it('Finding #3 (P2): keeps focus on mixerMuteBtn after click and isolates [M] propagation for non-editable targets while mixer is open', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onUiSound: vi.fn(),
    });
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    try {
      hud.update(createPreviewViewModelSource('battle').getSnapshot(), { isPreview: false });
      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const popoverMuteBtn = activeDom.host.findByClass('nc-audio-mixer-mute')!;

      toggleBtn.dispatch('click');
      popoverMuteBtn.focus();
      expect(activeDom.docState.activeElement).toBe(popoverMuteBtn);

      // Activating mute button inside dialog keeps focus on mixerMuteBtn (no blur out of dialog)
      popoverMuteBtn.dispatch('click');
      expect(onToggleMute).toHaveBeenCalledTimes(1);
      expect(popoverMuteBtn.blurCalls).toBe(0);
      expect(activeDom.docState.activeElement).toBe(popoverMuteBtn);

      // Outside click still blurs focused child when closing mixer
      activeDom.dispatchDocumentPointerDown(activeDom.host);
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBeNull();

      // Reopen mixer: [M] on non-editable target OUTSIDE mixerPopover is still isolated from downstream listeners
      toggleBtn.dispatch('click');
      downstreamSpy.mockClear();
      const mOutside = activeDom.dispatchWindowKey('m', { target: activeDom.host });
      expect(mOutside.prevented).toBe(true);
      expect(mOutside.stopped).toBe(true);
      expect(mOutside.immediateStopped).toBe(true);
      expect(onToggleMute).toHaveBeenCalledTimes(2);
      expect(downstreamSpy).not.toHaveBeenCalled();

      // External editable input outside mixer MUST NOT be intercepted by mixer [M]
      const externalInput = new FakeElement('input');
      const mEditable = activeDom.dispatchWindowKey('m', { target: externalInput });
      expect(mEditable.prevented).toBe(false);
      expect(onToggleMute).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('keydown', downstreamSpy);
      hud.destroy();
    }
  });

  it('Finding #4 (P2): runs mixer open/close/keyboard/pointer handlers safely on minimal stub DOMs without global Node, HTMLElement, or .contains()', () => {
    const prev = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_DOM_KEYS) {
      prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    const windowListeners: ListenerEntry[] = [];
    const documentListeners: ListenerEntry[] = [];
    const stubDocState: { activeElement: StubEl | null } = { activeElement: null };

    class StubEl {
      public readonly tagName: string;
      public id = '';
      public className = '';
      public hidden = false;
      public disabled = false;
      public type = '';
      public title = '';
      public value = '';
      public min = '';
      public max = '';
      public step = '';
      public htmlFor = '';
      public tabIndex = -1;
      public isContentEditable = false;
      public width = 0;
      public height = 0;
      public parentNode: StubEl | null = null;
      public readonly style: Record<string, string> = {};
      public readonly dataset: Record<string, string> = {};
      public readonly attributes = new Map<string, string>();
      public readonly children: StubEl[] = [];
      public readonly listeners: ListenerEntry[] = [];
      private _text = '';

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

      public get textContent(): string {
        return this.children.length === 0
          ? this._text
          : this._text + this.children.map((c) => c.textContent).join('');
      }

      public set textContent(v: string) {
        this._text = v;
        for (const c of this.children) c.parentNode = null;
        this.children.length = 0;
      }

      public appendChild<T extends StubEl>(c: T): T {
        c.parentNode = this;
        this.children.push(c);
        return c;
      }

      public removeChild(c: StubEl): void {
        const idx = this.children.indexOf(c);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          c.parentNode = null;
        }
      }

      public replaceChildren(...nodes: StubEl[]): void {
        for (const c of this.children) c.parentNode = null;
        this.children.length = 0;
        for (const n of nodes) this.appendChild(n);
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

      public addEventListener(type: string, listener: (ev: unknown) => void): void {
        this.listeners.push({ type, listener });
      }

      public removeEventListener(type: string, listener: (ev: unknown) => void): void {
        const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
        if (idx >= 0) this.listeners.splice(idx, 1);
      }

      public dispatch(type: string): void {
        for (const e of [...this.listeners]) {
          if (e.type === type) e.listener({ target: this });
        }
      }

      public focus(): void {
        stubDocState.activeElement = this;
      }

      public blur(): void {
        if (stubDocState.activeElement === this) {
          stubDocState.activeElement = null;
        }
      }

      public getContext(): null {
        return null;
      }

      public findAll(pred: (el: StubEl) => boolean): StubEl[] {
        const out: StubEl[] = [];
        if (pred(this)) out.push(this);
        for (const c of this.children) out.push(...c.findAll(pred));
        return out;
      }

      public findByClass(token: string): StubEl | null {
        return this.findAll((el) => el.classList.contains(token))[0] ?? null;
      }
    }

    try {
      // Intentionally delete Node / Element / HTMLElement / HTMLButtonElement globals
      Reflect.deleteProperty(globalThis, 'Node');
      Reflect.deleteProperty(globalThis, 'Element');
      Reflect.deleteProperty(globalThis, 'HTMLElement');
      Reflect.deleteProperty(globalThis, 'HTMLButtonElement');

      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          get activeElement(): StubEl | null {
            return stubDocState.activeElement;
          },
          createElement: (tag: string) => new StubEl(tag),
          addEventListener: (type: string, listener: (ev: unknown) => void) => {
            documentListeners.push({ type, listener });
          },
          removeEventListener: (type: string, listener: (ev: unknown) => void) => {
            const idx = documentListeners.findIndex((e) => e.type === type && e.listener === listener);
            if (idx >= 0) documentListeners.splice(idx, 1);
          },
        },
      });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          innerWidth: 1280,
          innerHeight: 720,
          devicePixelRatio: 1,
          addEventListener: (type: string, listener: (ev: unknown) => void) => {
            windowListeners.push({ type, listener });
          },
          removeEventListener: (type: string, listener: (ev: unknown) => void) => {
            const idx = windowListeners.findIndex((e) => e.type === type && e.listener === listener);
            if (idx >= 0) windowListeners.splice(idx, 1);
          },
        },
      });

      const host = new StubEl('div');
      const onToggleMute = vi.fn();
      const hud = mountHud(host as unknown as HTMLElement, {
        onToggleMute,
        onUiSound: vi.fn(),
      });

      const sendKey = (key: string, target: unknown, repeat = false) => {
        const evt = {
          key,
          repeat,
          defaultPrevented: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          target,
          preventDefault() {
            evt.defaultPrevented = true;
          },
          stopPropagation() {},
          stopImmediatePropagation() {},
        };
        for (const e of [...windowListeners]) {
          if (e.type === 'keydown') e.listener(evt);
        }
        return evt;
      };
      const sendDocMouseDown = (target: unknown) => {
        for (const e of [...documentListeners]) {
          if (e.type === 'mousedown') e.listener({ target });
        }
      };

      try {
        hud.update(createPreviewViewModelSource('battle').getSnapshot(), { isPreview: false });
        const toggleBtn = host.findByClass('nc-audio-mixer-toggle')!;
        const popover = host.findByClass('nc-audio-mixer-popover')!;
        const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

        // Closed state: keydown and mousedown MUST NOT throw without Node/HTMLElement/contains
        expect(() => sendKey(' ', host)).not.toThrow();
        expect(() => sendKey('m', host)).not.toThrow();
        expect(onToggleMute).toHaveBeenCalledTimes(1);
        expect(() => sendDocMouseDown(host)).not.toThrow();

        // Open mixer: Tab, repeat Tab, [M], outside click, and Escape all work without throwing
        expect(() => toggleBtn.dispatch('click')).not.toThrow();
        expect(popover.hidden).toBe(false);
        expect(stubDocState.activeElement).toBe(masterSlider);

        expect(() => sendKey('Tab', masterSlider, true)).not.toThrow();
        expect(stubDocState.activeElement).toBe(sfxSlider);

        expect(() => sendKey('m', sfxSlider)).not.toThrow();
        expect(onToggleMute).toHaveBeenCalledTimes(2);

        // Inside mousedown keeps open; outside mousedown closes and blurs active slider
        expect(() => sendDocMouseDown(sfxSlider)).not.toThrow();
        expect(popover.hidden).toBe(false);
        expect(() => sendDocMouseDown(host)).not.toThrow();
        expect(popover.hidden).toBe(true);
        expect(stubDocState.activeElement).toBeNull();

        // Reopen and close via Escape
        toggleBtn.dispatch('click');
        expect(popover.hidden).toBe(false);
        expect(() => sendKey('Escape', masterSlider)).not.toThrow();
        expect(popover.hidden).toBe(true);
      } finally {
        hud.destroy();
      }
      expect(windowListeners.length).toBe(0);
      expect(documentListeners.length).toBe(0);
    } finally {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('Finding #5 (P2): eliminates per-frame closure & object allocations in createLiveViewModelSource.getSnapshot() while preserving NaN/±Infinity/-0/non-record parity', () => {
    const { state, getIntentReadCount, resetIntentReadCount } = walkIntoBattleWithIntentSpy(20261130);
    let rawMixer: unknown = {
      masterVolume: -0,
      sfxVolume: Number.POSITIVE_INFINITY,
      ambienceVolume: Number.NEGATIVE_INFINITY,
    };

    const source = createLiveViewModelSource(() => state, {
      content: CONTENT_PACK,
      getAudioMuted: () => false,
      getAudioMixer: () => rawMixer as AudioMixerView | undefined,
    });

    const vm0 = source.getSnapshot();
    expect(vm0.audioMixer).toEqual({
      masterVolume: 0,
      sfxVolume: 1,
      ambienceVolume: 1,
    });
    expect(Object.is(vm0.audioMixer!.masterVolume, 0)).toBe(true);
    expect(Object.is(vm0.audioMixer!.masterVolume, -0)).toBe(false);

    // Equivalent normalized values on next frame -> exact === ref, 0 sim reads
    rawMixer = { masterVolume: 0, sfxVolume: Number.NaN, ambienceVolume: 1.5 };
    resetIntentReadCount();
    const vmSame = source.getSnapshot();
    expect(vmSame).toBe(vm0);
    expect(getIntentReadCount()).toBe(0);

    // Non-record values (null / array / primitive) omit audioMixer key cleanly
    for (const invalid of [null, [], 'loud', 42]) {
      rawMixer = invalid;
      resetIntentReadCount();
      const vmInvalid = source.getSnapshot();
      expect('audioMixer' in vmInvalid).toBe(false);
      expect(getIntentReadCount()).toBe(0);
    }

    // Hot-path zero-allocation invariants in src/ui/liveAdapter.ts:
    const adapterSrc = fs.readFileSync(path.resolve('src/ui/liveAdapter.ts'), 'utf8');
    expect(/function\s+clampAudioMixerUnit\s*\(/.test(adapterSrc)).toBe(true);
    const normMatch = /function\s+normalizeAudioMixer\s*\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(adapterSrc);
    expect(normMatch).not.toBeNull();
    expect(normMatch![1]).not.toMatch(/=>/);
    expect(normMatch![1]).not.toContain('clampUnit');

    const getSnapIdx = adapterSrc.indexOf('getSnapshot(): UiViewModel');
    const cacheCheckIdx = adapterSrc.indexOf('cachedViewModel !== null', getSnapIdx);
    expect(getSnapIdx).toBeGreaterThan(-1);
    expect(cacheCheckIdx).toBeGreaterThan(getSnapIdx);
    const preCacheSlice = adapterSrc.slice(getSnapIdx, cacheCheckIdx);
    expect(preCacheSlice).not.toContain('normalizeAudioMixer(');
  });

  it('Finding #6 (CSS Cascade): places base .nc-minimap-panel before .nc-hud--mixer-open .nc-minimap-panel', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const firstMatch = /\.nc-minimap-panel\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(firstMatch).toMatch(/width:\s*204px/);
    const baseIdx = css.search(/^\.nc-minimap-panel\s*\{/m);
    const mixerOpenIdx = css.search(/^\.nc-hud--mixer-open\s+\.nc-minimap-panel\s*\{/m);
    expect(baseIdx).toBeGreaterThan(-1);
    expect(mixerOpenIdx).toBeGreaterThan(baseIdx);
  });

  it('Finding #7 Part 1 (P2): covers .nc-hud--reduced-motion on separate WebKit and Moz mixer slider thumb rules', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    // Balanced CSS braces
    const openBraces = (css.match(/\{/g) ?? []).length;
    const closeBraces = (css.match(/\}/g) ?? []).length;
    expect(openBraces).toBe(closeBraces);

    // Separate WebKit and Moz reduced-motion blocks MUST include .nc-hud--reduced-motion and NEVER mix vendor pseudos
    expect(css).not.toMatch(/::-webkit-slider-thumb\s*,[^{]*::-moz-range-thumb/);
    expect(css).not.toMatch(/::-moz-range-thumb\s*,[^{]*::-webkit-slider-thumb/);

    const webkitReducedRule =
      /([^{}]*\.nc-hud--reduced-motion\s+\.nc-audio-mixer-slider::-webkit-slider-thumb[^{}]*)\{([^}]*)\}/.exec(
        css,
      );
    expect(webkitReducedRule).not.toBeNull();
    expect(webkitReducedRule![1]).not.toContain('::-moz-range-thumb');
    expect(webkitReducedRule![2]).toMatch(/transition-duration:\s*0\.01ms\s*!important/i);
    expect(webkitReducedRule![2]).toMatch(/transform:\s*none\s*!important/i);

    const mozReducedRule =
      /([^{}]*\.nc-hud--reduced-motion\s+\.nc-audio-mixer-slider::-moz-range-thumb[^{}]*)\{([^}]*)\}/.exec(
        css,
      );
    expect(mozReducedRule).not.toBeNull();
    expect(mozReducedRule![1]).not.toContain('::-webkit-slider-thumb');
    expect(mozReducedRule![2]).toMatch(/transition-duration:\s*0\.01ms\s*!important/i);
    expect(mozReducedRule![2]).toMatch(/transform:\s*none\s*!important/i);

    // Runtime check: reducedStimulus: true toggles .nc-hud--reduced-motion on root even without container.dataset
    activeDom = installFakeDom();
    const hostWithoutDataset = activeDom.host as unknown as Record<string, unknown>;
    Object.defineProperty(hostWithoutDataset, 'dataset', {
      value: undefined,
      configurable: true,
    });
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false, reducedStimulus: true });
      const rootEl = activeDom.host.findByClass('nc-hud')!;
      expect(rootEl.classList.contains('nc-hud--reduced-motion')).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('Finding #7 Part 2 (P2): scans container.children with 0 querySelectorAll calls & 0 mutations when backdrops are hidden, detects visible dialogs, and keeps querySelectorAll fallback', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });

    try {
      const dungeonSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(dungeonSnap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      // Mount hidden sibling backdrops (Codex / BaseCamp / Chronicle / Settlement / Pact-Replace)
      // whose inner [role="dialog"] elements intentionally do NOT have .hidden = true.
      const hiddenCodexBackdrop = new FakeElement('div');
      hiddenCodexBackdrop.hidden = true;
      const hiddenCodexDialog = new FakeElement('div');
      hiddenCodexDialog.setAttribute('role', 'dialog');
      for (let i = 0; i < 40; i += 1) {
        hiddenCodexDialog.appendChild(new FakeElement('div'));
      }
      hiddenCodexBackdrop.appendChild(hiddenCodexDialog);
      let hiddenCodexChildrenReads = 0;
      const hiddenCodexChildrenArr = hiddenCodexBackdrop.children;
      Object.defineProperty(hiddenCodexBackdrop, 'children', {
        configurable: true,
        get() {
          hiddenCodexChildrenReads += 1;
          return hiddenCodexChildrenArr;
        },
      });
      activeDom.host.appendChild(hiddenCodexBackdrop);

      const pactBackdrop = new FakeElement('div');
      pactBackdrop.hidden = true;
      const pactDialog = new FakeElement('div');
      pactDialog.setAttribute('role', 'dialog');
      const pactBtn = new FakeButtonElement();
      pactDialog.appendChild(pactBtn);
      pactBackdrop.appendChild(pactDialog);
      activeDom.host.appendChild(pactBackdrop);

      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');

      // Open mixer while all sibling backdrops are hidden
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      // Steady frames with mixer open: 0 querySelectorAll calls, 0 hidden-subtree reads, 0 DOM mutations
      qsaSpy.mockClear();
      hiddenCodexChildrenReads = 0;
      activeDom.counters.reset();
      hud.update(dungeonSnap, { isPreview: false });
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(qsaSpy).toHaveBeenCalledTimes(0);
      expect(hiddenCodexChildrenReads).toBe(0);
      expect(
        activeDom.counters.total,
        `steady frame with mixer open mutated DOM: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Tab trapping still active while sibling backdrops are hidden, with 0 querySelectorAll calls
      const tabWhileHidden = activeDom.dispatchWindowKey('Tab', { target: masterSlider });
      expect(tabWhileHidden.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Visible backdrop whose inner [role="dialog"] is explicitly hidden -> returns false (keeps mixer open)
      pactBackdrop.hidden = false;
      pactDialog.hidden = true;
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Unhide sibling dialog (e.g. Pact-Replace / Codex / Chronicle / Settlement / BaseCamp)
      pactDialog.hidden = false;
      pactBtn.focus();
      const tabWhileVisible = activeDom.dispatchWindowKey('Tab', { target: pactBtn });
      expect(tabWhileVisible.prevented).toBe(false);
      expect(tabWhileVisible.immediateStopped).toBe(false);
      expect(activeDom.docState.activeElement).toBe(pactBtn);
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Next hud.update() auto-closes open mixer without focus theft and with 0 querySelectorAll calls
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBe(pactBtn);
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Direct-child visible [role="dialog"] is also detected with 0 querySelectorAll calls
      pactBackdrop.hidden = true;
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      const directDialog = new FakeElement('div');
      directDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(directDialog);
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(qsaSpy).toHaveBeenCalledTimes(0);
      directDialog.remove();
    } finally {
      hud.destroy();
    }

    // Fallback compatibility: minimal mock container with absent or non-iterable `children` uses `querySelectorAll`
    for (const childrenMode of ['absent', 'non-iterable'] as const) {
      const innerHost = new FakeElement('div');
      const externalBackdrop = new FakeElement('div');
      externalBackdrop.hidden = true;
      const externalDialog = new FakeElement('div');
      externalDialog.setAttribute('role', 'dialog');
      const externalBtn = new FakeButtonElement();
      externalDialog.appendChild(externalBtn);
      externalBackdrop.appendChild(externalDialog);

      const fallbackQsa = vi.fn((selector: string) =>
        selector === '[role="dialog"]'
          ? [...innerHost.querySelectorAll(selector), externalDialog]
          : [],
      );
      const mockContainer: Record<string, unknown> = {
        appendChild: (node: FakeElement) => innerHost.appendChild(node),
        querySelectorAll: fallbackQsa,
        ...(childrenMode === 'non-iterable' ? { children: { length: 0 } } : {}),
      };

      const fallbackHud = mountHud(mockContainer as unknown as HTMLElement, {
        onToggleMute: vi.fn(),
        onUiSound: vi.fn(),
      });
      try {
        const snap = createPreviewViewModelSource('dungeon').getSnapshot();
        fallbackHud.update(snap, { isPreview: false });
        const toggleBtn = innerHost.findByClass('nc-audio-mixer-toggle')!;
        const popover = innerHost.findByClass('nc-audio-mixer-popover')!;

        toggleBtn.dispatch('click');
        expect(popover.hidden).toBe(false);

        // Hidden external dialog via fallback querySelectorAll -> mixer stays open
        fallbackQsa.mockClear();
        fallbackHud.update(snap, { isPreview: false });
        expect(fallbackQsa).toHaveBeenCalledTimes(1);
        expect(popover.hidden).toBe(false);

        // Visible external dialog via fallback querySelectorAll -> yields keyboard & auto-closes mixer
        externalBackdrop.hidden = false;
        externalBtn.focus();
        const tabRes = activeDom.dispatchWindowKey('Tab', { target: externalBtn });
        expect(tabRes.prevented).toBe(false);
        expect(activeDom.docState.activeElement).toBe(externalBtn);

        fallbackHud.update(snap, { isPreview: false });
        expect(popover.hidden).toBe(true);
        expect(activeDom.docState.activeElement).toBe(externalBtn);
      } finally {
        fallbackHud.destroy();
        activeDom.docState.activeElement = null;
      }
    }
  });

  it('R79-4 (P2): ignores inherited prototype properties in normalizeAudioMixer and createLiveViewModelSource.getSnapshot()', () => {
    const { state } = walkIntoBattleWithIntentSpy(20261130);
    const inheritedOnly = Object.create({
      masterVolume: 0.1,
      sfxVolume: 0.2,
      ambienceVolume: 0.3,
    }) as AudioMixerView;

    const vmProjected = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      audioMixer: inheritedOnly,
    });
    expect(vmProjected.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 1,
      ambienceVolume: 1,
    });

    const partialOwn = Object.assign(
      Object.create({ masterVolume: 0.1, sfxVolume: 0.2, ambienceVolume: 0.3 }),
      { sfxVolume: 0.45 },
    ) as AudioMixerView;
    const source = createLiveViewModelSource(() => state, {
      content: CONTENT_PACK,
      getAudioMixer: () => partialOwn,
    });
    const vmLive = source.getSnapshot();
    expect(vmLive.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 0.45,
      ambienceVolume: 1,
    });
  });

  it('R79-2 (P1): guards all remaining relic/synergy/skill/party DOM handlers in hud.ts when global Node/Element/HTMLElement/HTMLButtonElement and .contains() are absent', () => {
    const prevGlobals = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_DOM_KEYS) {
      prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    const windowListeners: ListenerEntry[] = [];
    const documentListeners: ListenerEntry[] = [];
    const createdByClass = new Map<string, MinimalStubEl>();

    interface MinimalStubEl {
      tagName: string;
      id: string;
      className: string;
      hidden: boolean;
      disabled: boolean;
      type: string;
      value: string;
      min: string;
      max: string;
      step: string;
      htmlFor: string;
      tabIndex: number;
      title: string;
      textContent: string;
      width: number;
      height: number;
      scrollWidth: number;
      clientWidth: number;
      scrollLeft: number;
      parentNode: MinimalStubEl | null;
      parentElement: MinimalStubEl | null;
      children: MinimalStubEl[];
      style: Record<string, string>;
      dataset: Record<string, string>;
      classList: {
        add: () => void;
        remove: () => void;
        contains: () => boolean;
        toggle: () => boolean;
      };
      listeners: ListenerEntry[];
      appendChild: (child: MinimalStubEl) => MinimalStubEl;
      removeChild: (child: MinimalStubEl) => void;
      replaceChildren: (...nodes: MinimalStubEl[]) => void;
      remove: () => void;
      setAttribute: (k: string, v: string) => void;
      getAttribute: () => null;
      removeAttribute: () => void;
      addEventListener: (type: string, listener: (e: unknown) => void) => void;
      removeEventListener: (type: string, listener: (e: unknown) => void) => void;
      getContext: () => null;
      focus: () => void;
      blur: () => void;
    }

    const makeStub = (tag: string): MinimalStubEl => {
      let cls = '';
      const el: MinimalStubEl = {
        tagName: tag.toUpperCase(),
        id: '',
        get className() {
          return cls;
        },
        set className(v: string) {
          cls = v;
          for (const tok of v.split(/\s+/).filter(Boolean)) {
            if (!createdByClass.has(tok)) {
              createdByClass.set(tok, el);
            }
          }
        },
        hidden: false,
        disabled: false,
        type: '',
        value: '',
        min: '',
        max: '',
        step: '',
        htmlFor: '',
        tabIndex: -1,
        title: '',
        textContent: '',
        width: 0,
        height: 0,
        scrollWidth: 0,
        clientWidth: 0,
        scrollLeft: 0,
        parentNode: null,
        parentElement: null,
        children: [],
        style: {},
        dataset: {},
        classList: {
          add: () => {},
          remove: () => {},
          contains: () => false,
          toggle: () => false,
        },
        listeners: [],
        appendChild(child) {
          child.parentNode = el;
          child.parentElement = el;
          el.children.push(child);
          return child;
        },
        removeChild(child) {
          const i = el.children.indexOf(child);
          if (i >= 0) {
            el.children.splice(i, 1);
            child.parentNode = null;
            child.parentElement = null;
          }
        },
        replaceChildren(...nodes) {
          el.children.length = 0;
          for (const n of nodes) {
            n.parentNode = el;
            n.parentElement = el;
            el.children.push(n);
          }
        },
        remove() {
          el.parentNode?.removeChild(el);
        },
        setAttribute() {},
        getAttribute: () => null,
        removeAttribute() {},
        addEventListener(type, listener) {
          el.listeners.push({ type, listener });
        },
        removeEventListener(type, listener) {
          const i = el.listeners.findIndex((e) => e.type === type && e.listener === listener);
          if (i >= 0) el.listeners.splice(i, 1);
        },
        getContext: () => null,
        focus() {},
        blur() {},
      };
      return el;
    };

    try {
      for (const k of ['Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const) {
        Reflect.deleteProperty(globalThis, k);
      }
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          activeElement: null,
          createElement: (tag: string) => makeStub(tag),
          addEventListener: (type: string, listener: (e: unknown) => void) =>
            documentListeners.push({ type, listener }),
          removeEventListener: (type: string, listener: (e: unknown) => void) => {
            const i = documentListeners.findIndex((e) => e.type === type && e.listener === listener);
            if (i >= 0) documentListeners.splice(i, 1);
          },
        },
      });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          innerWidth: 1280,
          innerHeight: 720,
          devicePixelRatio: 1,
          addEventListener: (type: string, listener: (e: unknown) => void) =>
            windowListeners.push({ type, listener }),
          removeEventListener: (type: string, listener: (e: unknown) => void) => {
            const i = windowListeners.findIndex((e) => e.type === type && e.listener === listener);
            if (i >= 0) windowListeners.splice(i, 1);
          },
        },
      });

      const host = makeStub('div');
      const hud = mountHud(host as unknown as HTMLElement, {
        onToggleMute: vi.fn(),
        onUiSound: vi.fn(),
      });
      try {
        const snap = createPreviewViewModelSource('battle').getSnapshot();
        hud.update(snap, { isPreview: false });

        const fireOn = (cls: string, type: string, evt: Record<string, unknown>): void => {
          const el = createdByClass.get(cls);
          expect(el, `expected element .${cls}`).toBeDefined();
          for (const entry of [...el!.listeners]) {
            if (entry.type === type) {
              entry.listener(evt);
            }
          }
        };

        const dummyTarget = makeStub('span');
        expect(() => fireOn('nc-relic-list', 'click', { target: dummyTarget })).not.toThrow();
        expect(() => fireOn('nc-relic-list', 'mouseover', { target: dummyTarget })).not.toThrow();
        expect(() => fireOn('nc-synergy-strip', 'click', { target: dummyTarget })).not.toThrow();
        expect(() =>
          fireOn('nc-relic-panel', 'mouseout', { target: dummyTarget, relatedTarget: dummyTarget }),
        ).not.toThrow();
        expect(() =>
          fireOn('nc-relic-panel', 'focusout', { target: dummyTarget, relatedTarget: dummyTarget }),
        ).not.toThrow();
        expect(() => fireOn('nc-battle-actions', 'mouseover', { target: dummyTarget })).not.toThrow();
        expect(() => fireOn('nc-party-strip', 'mouseover', { target: dummyTarget })).not.toThrow();
        expect(() =>
          fireOn('nc-party-strip', 'mouseout', { target: dummyTarget, relatedTarget: dummyTarget }),
        ).not.toThrow();
        expect(() =>
          fireOn('nc-party-strip', 'focusout', { target: dummyTarget, relatedTarget: dummyTarget }),
        ).not.toThrow();
      } finally {
        hud.destroy();
      }
    } finally {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prevGlobals.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('R3-5a (P2): detects visible [role="dialog"] nested 5 levels under container (auto-closes mixer & yields Tab/Escape/M) with 0 querySelectorAll calls', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const onOpenCodex = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onOpenCodex,
      onUiSound: vi.fn(),
    });

    try {
      const dungeonSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(dungeonSnap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      // container > w1 > w2 > w3 > w4 > dialog (5 levels beneath container)
      const w1 = new FakeElement('div');
      w1.hidden = true;
      const w2 = new FakeElement('div');
      const w3 = new FakeElement('div');
      const w4 = new FakeElement('div');
      const deepDialog = new FakeElement('div');
      deepDialog.setAttribute('role', 'dialog');
      const deepBtn = new FakeButtonElement();
      deepDialog.appendChild(deepBtn);
      w4.appendChild(deepDialog);
      w3.appendChild(w4);
      w2.appendChild(w3);
      w1.appendChild(w2);
      activeDom.host.appendChild(w1);

      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');

      // Open mixer while outer wrapper w1 is hidden -> mixer stays open & traps Tab
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(masterSlider);
      qsaSpy.mockClear();

      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(false);
      const tabHidden = activeDom.dispatchWindowKey('Tab', { target: masterSlider });
      expect(tabHidden.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Reveal w1 -> deep [role="dialog"] 5 levels down MUST yield Tab, Escape, and M with 0 querySelectorAll calls
      w1.hidden = false;
      deepBtn.focus();

      const tabVisible = activeDom.dispatchWindowKey('Tab', { target: deepBtn });
      expect(tabVisible.prevented).toBe(false);
      expect(tabVisible.stopped).toBe(false);
      expect(tabVisible.immediateStopped).toBe(false);
      expect(activeDom.docState.activeElement).toBe(deepBtn);

      const escVisible = activeDom.dispatchWindowKey('Escape', { target: deepBtn });
      expect(escVisible.prevented).toBe(false);
      expect(escVisible.stopped).toBe(false);
      expect(escVisible.immediateStopped).toBe(false);
      expect(popover.hidden).toBe(false);

      const mVisible = activeDom.dispatchWindowKey('m', { target: deepBtn });
      expect(mVisible.prevented).toBe(false);
      expect(mVisible.stopped).toBe(false);
      expect(mVisible.immediateStopped).toBe(false);
      expect(onToggleMute).not.toHaveBeenCalled();

      const cVisible = activeDom.dispatchWindowKey('c', { target: deepBtn });
      expect(cVisible.prevented).toBe(false);
      expect(onOpenCodex).not.toHaveBeenCalled();

      // Next hud.update() auto-closes open mixer without stealing focus and with 0 querySelectorAll calls
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBe(deepBtn);
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Hiding an intermediate wrapper (w3) restores mixer interactivity with 0 querySelectorAll calls
      w3.hidden = true;
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(false);
      const tabMidHidden = activeDom.dispatchWindowKey('Tab', { target: masterSlider });
      expect(tabMidHidden.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);
      expect(qsaSpy).toHaveBeenCalledTimes(0);
    } finally {
      hud.destroy();
    }
  });

  it('R3-5b (P2): bounds visible sibling subtree scan to <= 64 visited nodes on >100-div pathological trees with 0 querySelectorAll calls and 0 mutations', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });

    try {
      const dungeonSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(dungeonSnap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      // Mount a pathological visible sibling subtree containing 120 non-dialog divs (121 nodes total)
      const bigSibling = new FakeElement('div');
      const trackedNodes: FakeElement[] = [bigSibling];
      for (let i = 0; i < 120; i += 1) {
        const div = new FakeElement('div');
        bigSibling.appendChild(div);
        trackedNodes.push(div);
      }
      activeDom.host.appendChild(bigSibling);

      const visited = new Set<FakeElement>();
      for (const el of trackedNodes) {
        const origGetAttr = el.getAttribute.bind(el);
        el.getAttribute = (name: string): string | null => {
          visited.add(el);
          return origGetAttr(name);
        };
        let hiddenFlag = el.hidden;
        Object.defineProperty(el, 'hidden', {
          configurable: true,
          get() {
            visited.add(el);
            return hiddenFlag;
          },
          set(val: boolean) {
            hiddenFlag = Boolean(val);
          },
        });
      }

      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);

      // Steady frame while mixer is open: strictly <= 64 visited nodes, 0 querySelectorAll, 0 DOM mutations
      visited.clear();
      qsaSpy.mockClear();
      activeDom.counters.reset();
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(visited.size).toBeGreaterThan(0);
      expect(visited.size).toBeLessThanOrEqual(64);
      expect(qsaSpy).toHaveBeenCalledTimes(0);
      expect(
        activeDom.counters.total,
        `pathological visible sibling frame mutated DOM: ${activeDom.counters.ops.join(', ')}`,
      ).toBe(0);

      // Keyboard check also obeys <= 64 visited-node budget with 0 querySelectorAll calls
      visited.clear();
      const tabRes = activeDom.dispatchWindowKey('Tab', { target: masterSlider });
      expect(tabRes.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);
      expect(visited.size).toBeGreaterThan(0);
      expect(visited.size).toBeLessThanOrEqual(64);
      expect(qsaSpy).toHaveBeenCalledTimes(0);
    } finally {
      hud.destroy();
    }
  });

  it('R3-5c (P2): falls back to querySelectorAll when stub container exposes empty children: [] while keeping 0 querySelectorAll calls on normal containers', () => {
    activeDom = installFakeDom();
    const innerHost = new FakeElement('div');
    const externalBackdrop = new FakeElement('div');
    externalBackdrop.hidden = true;
    const externalDialog = new FakeElement('div');
    externalDialog.setAttribute('role', 'dialog');
    const externalBtn = new FakeButtonElement();
    externalDialog.appendChild(externalBtn);
    externalBackdrop.appendChild(externalDialog);

    const fallbackQsa = vi.fn((selector: string) =>
      selector === '[role="dialog"]'
        ? [...innerHost.querySelectorAll(selector), externalDialog]
        : [],
    );
    const stubContainer = {
      children: [] as FakeElement[],
      appendChild: (node: FakeElement) => innerHost.appendChild(node),
      querySelectorAll: fallbackQsa,
    };

    const hud = mountHud(stubContainer as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });
      const toggleBtn = innerHost.findByClass('nc-audio-mixer-toggle')!;
      const popover = innerHost.findByClass('nc-audio-mixer-popover')!;

      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);

      // Hidden external dialog via fallback querySelectorAll -> mixer stays open
      fallbackQsa.mockClear();
      hud.update(snap, { isPreview: false });
      expect(fallbackQsa).toHaveBeenCalledTimes(1);
      expect(popover.hidden).toBe(false);

      // Visible external dialog via fallback querySelectorAll -> yields Tab and auto-closes mixer
      externalBackdrop.hidden = false;
      externalBtn.focus();
      const tabRes = activeDom.dispatchWindowKey('Tab', { target: externalBtn });
      expect(tabRes.prevented).toBe(false);
      expect(activeDom.docState.activeElement).toBe(externalBtn);

      hud.update(snap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBe(externalBtn);
    } finally {
      hud.destroy();
    }
  });

  it('R5-B #1 (P1): detects visible [role="dialog"] siblings mounted AFTER a >=64-node visible sibling (fair round-robin scan, 0 querySelectorAll)', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const onOpenCodex = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onOpenCodex,
      onUiSound: vi.fn(),
    });
    try {
      const dungeonSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(dungeonSnap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;

      // Mount a huge visible non-dialog sibling (120 children) BEFORE the modal backdrop
      const bigSibling = new FakeElement('div');
      for (let i = 0; i < 120; i += 1) {
        bigSibling.appendChild(new FakeElement('div'));
      }
      activeDom.host.appendChild(bigSibling);

      // Mount a modal backdrop (like codexModal/chronicleModal) AFTER bigSibling
      const modalBackdrop = new FakeElement('div');
      modalBackdrop.className = 'nc-codex-backdrop';
      const modalDialog = new FakeElement('div');
      modalDialog.setAttribute('role', 'dialog');
      const modalBtn = new FakeButtonElement();
      modalDialog.appendChild(modalBtn);
      modalBackdrop.appendChild(modalDialog);
      modalBackdrop.hidden = true;
      activeDom.host.appendChild(modalBackdrop);

      const qsaSpy = vi.spyOn(activeDom.host, 'querySelectorAll');

      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);

      // Reveal modalBackdrop mounted after the 120-node sibling
      modalBackdrop.hidden = false;
      modalBtn.focus();
      qsaSpy.mockClear();

      const tabRes = activeDom.dispatchWindowKey('Tab', { target: modalBtn });
      expect(tabRes.prevented).toBe(false);
      expect(tabRes.immediateStopped).toBe(false);
      expect(activeDom.docState.activeElement).toBe(modalBtn);

      const escRes = activeDom.dispatchWindowKey('Escape', { target: modalBtn });
      expect(escRes.prevented).toBe(false);
      expect(escRes.immediateStopped).toBe(false);

      const mRes = activeDom.dispatchWindowKey('m', { target: modalBtn });
      expect(mRes.prevented).toBe(false);
      expect(onToggleMute).not.toHaveBeenCalled();

      const cRes = activeDom.dispatchWindowKey('c', { target: modalBtn });
      expect(cRes.prevented).toBe(false);
      expect(onOpenCodex).not.toHaveBeenCalled();

      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBe(modalBtn);
      expect(qsaSpy).toHaveBeenCalledTimes(0);

      // Also detects a 5-level deep visible dialog mounted AFTER the 120-node sibling
      modalBackdrop.hidden = true;
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      const w1 = new FakeElement('div');
      const w2 = new FakeElement('div');
      const w3 = new FakeElement('div');
      const w4 = new FakeElement('div');
      const w5 = new FakeElement('div');
      const deepDialog = new FakeElement('div');
      deepDialog.setAttribute('role', 'dialog');
      const deepBtn = new FakeButtonElement();
      deepDialog.appendChild(deepBtn);
      w5.appendChild(deepDialog);
      w4.appendChild(w5);
      w3.appendChild(w4);
      w2.appendChild(w3);
      w1.appendChild(w2);
      activeDom.host.appendChild(w1);
      deepBtn.focus();
      qsaSpy.mockClear();

      const deepTabRes = activeDom.dispatchWindowKey('Tab', { target: deepBtn });
      expect(deepTabRes.prevented).toBe(false);
      hud.update(dungeonSnap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBe(deepBtn);
      expect(qsaSpy).toHaveBeenCalledTimes(0);
    } finally {
      hud.destroy();
    }
  });

  it('R5-B #6 (P2): mute/mixer toggle/close click handlers do not crash on minimal stub DOMs omitting .blur()', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onUiSound,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const topRight = activeDom.host.findByClass('nc-topbar-right')!;
      const muteBtn = topRight.children.find((el) => el.textContent.includes('[M]'))!;
      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const closeBtn = activeDom.host.findByClass('nc-audio-mixer-close')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;

      // Shadow .blur with undefined to mimic minimal stub DOMs
      Object.defineProperty(muteBtn, 'blur', { value: undefined, configurable: true });
      Object.defineProperty(toggleBtn, 'blur', { value: undefined, configurable: true });
      Object.defineProperty(closeBtn, 'blur', { value: undefined, configurable: true });

      expect(() => muteBtn.dispatch('click')).not.toThrow();
      expect(onToggleMute).toHaveBeenCalledTimes(1);

      expect(() => toggleBtn.dispatch('click')).not.toThrow();
      expect(popover.hidden).toBe(false);

      expect(() => closeBtn.dispatch('click')).not.toThrow();
      expect(popover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('R83-6 HUD hook: invokes onCommitAudioPreferences on slider change and open->closed popover close, never on rapid input drags', () => {
    activeDom = installFakeDom();
    const onSetMasterVolume = vi.fn();
    const onCommitAudioPreferences = vi.fn();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onSetMasterVolume,
      onCommitAudioPreferences,
      onUiSound,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const closeBtn = activeDom.host.findByClass('nc-audio-mixer-close')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      toggleBtn.dispatch('click');
      expect(onCommitAudioPreferences).not.toHaveBeenCalled();

      // Rapid slider input drag must NOT commit preferences yet
      for (const pct of ['60', '62', '65', '70']) {
        masterSlider!.value = pct;
        masterSlider!.dispatch('input');
      }
      expect(onSetMasterVolume).toHaveBeenLastCalledWith(0.7);
      expect(onCommitAudioPreferences).not.toHaveBeenCalled();

      // Slider change commits once
      masterSlider!.dispatch('change');
      expect(onCommitAudioPreferences).toHaveBeenCalledTimes(1);

      // Closing open popover commits once
      closeBtn.dispatch('click');
      expect(onCommitAudioPreferences).toHaveBeenCalledTimes(2);
    } finally {
      hud.destroy();
    }
  });

  it('R5-Fix Batch1 Verifier #1/#2 (P2/P3): zero DOM dialog scans on unrelated/repeat/editable keydowns when mixer is closed, and 64x64 non-dialog trees + throwing children getter stay bounded & leak-free', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      // Mount a visible 2-level 64x64 sibling subtree and spy on hidden/getAttribute/children reads
      const gridRoot = new FakeElement('div');
      let rootReads = 0;
      let childListReads = 0;
      const origRootGetAttr = gridRoot.getAttribute.bind(gridRoot);
      gridRoot.getAttribute = (name: string) => {
        rootReads += 1;
        return origRootGetAttr(name);
      };
      for (let i = 0; i < 64; i += 1) {
        const row = new FakeElement('div');
        const rowChildren: FakeElement[] = [];
        for (let j = 0; j < 64; j += 1) {
          rowChildren.push(new FakeElement('div'));
        }
        Object.defineProperty(row, 'children', {
          configurable: true,
          get() {
            childListReads += 1;
            return rowChildren;
          },
        });
        gridRoot.appendChild(row);
      }
      activeDom.host.appendChild(gridRoot);

      // 1. When mixer is closed: WASD, Arrow repeat, Space, Tab, Escape, and typing in input incur ZERO DOM scans
      rootReads = 0;
      childListReads = 0;
      const inputEl = new FakeElement('input');
      activeDom.dispatchWindowKey('w');
      activeDom.dispatchWindowKey('ArrowRight', { repeat: true });
      activeDom.dispatchWindowKey('1');
      activeDom.dispatchWindowKey('Space');
      activeDom.dispatchWindowKey('Tab');
      activeDom.dispatchWindowKey('Escape');
      activeDom.dispatchWindowKey('m', { target: inputEl });
      activeDom.dispatchWindowKey('c', { target: inputEl });
      expect(rootReads).toBe(0);
      expect(childListReads).toBe(0);

      // 2. When mixer is open: 64x64 sibling tree skips .children reads on all 63 rows once backlog >= remaining
      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      toggleBtn.dispatch('click');
      rootReads = 0;
      childListReads = 0;
      hud.update(snap, { isPreview: false });
      expect(rootReads).toBe(3); // 1 visit of gridRoot: hidden + aria-hidden + role
      expect(childListReads).toBe(0); // backlog (63) === remaining (63) -> 0 unreachable grandchild queues

      // 3. R6 #6 + R19 #3: throwing .children getter during scan is caught cleanly, cleans up dialogScanBranches in finally, and recovers cleanly
      const hostileSibling = new FakeElement('div');
      let shouldThrow = true;
      Object.defineProperty(hostileSibling, 'children', {
        configurable: true,
        get() {
          if (shouldThrow) {
            shouldThrow = false;
            throw new Error('Injected hostile children getter');
          }
          return [];
        },
      });
      activeDom.host.appendChild(hostileSibling);
      expect(() => hud.update(snap, { isPreview: false })).not.toThrow();
      expect(shouldThrow).toBe(false);

      // After throw, mounting a visible dialog detects it cleanly without leaked/corrupted scratch state
      const afterThrowBackdrop = new FakeElement('div');
      const afterThrowDialog = new FakeElement('div');
      afterThrowDialog.setAttribute('role', 'dialog');
      afterThrowBackdrop.appendChild(afterThrowDialog);
      activeDom.host.appendChild(afterThrowBackdrop);
      hud.update(snap, { isPreview: false });
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      expect(popover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('R6 #3 (P2) & R86-Play-2 (P2): survives undefined event.key (Chromium autofill) on keydown, and pointer click on close (detail >= 1) does not leave focus stuck on mixer toggle while keyboard click (detail === 0) restores focus', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      // 1. R6 #3: keydown with event.key === undefined inside input & with mixer closed/open must NOT throw TypeError
      const inputEl = new FakeElement('input');
      expect(() =>
        activeDom!.dispatchWindowKey(undefined as unknown as string, { target: inputEl }),
      ).not.toThrow();

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const closeBtn = activeDom.host.findByClass('nc-audio-mixer-close')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;

      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(() =>
        activeDom!.dispatchWindowKey(undefined as unknown as string, { target: inputEl }),
      ).not.toThrow();

      // 2. R86-Play-2: pointer click on × (detail === 1) closes WITHOUT restoring focus onto toggleBtn
      const focusBeforePointerClose = toggleBtn.focusCalls;
      closeBtn.focus();
      closeBtn.dispatch('click', { detail: 1 });
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.focusCalls).toBe(focusBeforePointerClose);
      expect(activeDom.docState.activeElement).not.toBe(toggleBtn);

      // 3. Keyboard activation on × (detail === 0) STILL restores focus onto toggleBtn
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      const focusBeforeKeyClose = toggleBtn.focusCalls;
      closeBtn.dispatch('click', { detail: 0 });
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.focusCalls).toBe(focusBeforeKeyClose + 1);
      expect(activeDom.docState.activeElement).toBe(toggleBtn);
    } finally {
      hud.destroy();
    }
  });

  it('R7 #3 (P2): refuses to open mixerPopover or steal focus while another visible role=dialog modal is open', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const modal = new FakeElement('div');
      modal.setAttribute('role', 'dialog');
      const modalBtn = new FakeElement('button');
      modal.appendChild(modalBtn);
      activeDom.host.appendChild(modal);
      modalBtn.focus();

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      onUiSound.mockClear();

      // Clicking toggle while a blocking dialog is visible must NOT open popover or steal focus
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(activeDom.docState.activeElement).toBe(modalBtn);
      expect(onUiSound).not.toHaveBeenCalled();

      // Once the blocking dialog hides, toggle opens mixer cleanly
      modal.hidden = true;
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(onUiSound).toHaveBeenCalledWith('focus');
    } finally {
      hud.destroy();
    }
  });

  it('R8 #3 (P2): exposes silent closeMixer() for modal-open synchronization and suppresses onDocumentPointerDown sound when another visible dialog is open', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn();
    const onCommitAudioPreferences = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onOpenCodex: vi.fn(),
      onUiSound,
      onCommitAudioPreferences,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;

      // 1. closeMixer() closes an open mixer silently while still committing dirty prefs
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      onUiSound.mockClear();
      onCommitAudioPreferences.mockClear();
      expect(typeof hud.closeMixer).toBe('function');
      hud.closeMixer?.();
      expect(popover.hidden).toBe(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(onUiSound).not.toHaveBeenCalled();
      expect(onCommitAudioPreferences).toHaveBeenCalledTimes(1);

      // 2. If mixer was already open when a blocking modal appeared without hud.update(),
      //    clicking inside that modal closes mixer WITHOUT firing extra onUiSound('focus')
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      const modal = new FakeElement('div');
      modal.setAttribute('role', 'dialog');
      const modalBtn = new FakeElement('button');
      modal.appendChild(modalBtn);
      activeDom.host.appendChild(modal);

      onUiSound.mockClear();
      activeDom.dispatchDocumentPointerDown(modalBtn);
      expect(popover.hidden).toBe(true);
      expect(onUiSound).not.toHaveBeenCalled();
    } finally {
      hud.destroy();
    }
  });

  it('R92-Play-1 (P1): [C] opens codex & silently closes mixer while focus is on mixer range sliders, and pointerdown on codex/motion/mute topbar buttons suppresses duplicate close click', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn();
    const onOpenCodex = vi.fn();
    const onToggleMute = vi.fn();
    const onToggleMotionMode = vi.fn();
    const onCommitAudioPreferences = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onOpenCodex,
      onToggleMotionMode,
      onUiSound,
      onCommitAudioPreferences,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const sliders = popover.findAll((el) => el.tagName === 'INPUT');
      expect(sliders).toHaveLength(3);
      const [masterSlider, sfxSlider, ambienceSlider] = sliders;

      // 1. Open mixer (auto-focuses masterSlider <input type="range">) -> pressing [C] on each slider closes mixer silently and opens codex!
      for (const slider of [masterSlider!, sfxSlider!, ambienceSlider!]) {
        toggleBtn.dispatch('click');
        expect(popover.hidden).toBe(false);
        onUiSound.mockClear();
        onOpenCodex.mockClear();
        onCommitAudioPreferences.mockClear();

        const ev = activeDom.dispatchWindowKey('c', { target: slider });
        expect(ev.prevented).toBe(true);
        expect(ev.stopped).toBe(true);
        expect(ev.immediateStopped).toBe(true);
        expect(popover.hidden).toBe(true);
        expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
        expect(onOpenCodex).toHaveBeenCalledTimes(1);
        expect(onCommitAudioPreferences).toHaveBeenCalledTimes(1);
        expect(onUiSound).not.toHaveBeenCalled();
      }

      // 2. External <input type="text"> outside mixer MUST still block [C]
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      onOpenCodex.mockClear();
      const extInput = new FakeElement('input');
      extInput.type = 'text';
      activeDom.host.appendChild(extInput);
      const extEv = activeDom.dispatchWindowKey('c', { target: extInput });
      expect(extEv.prevented).toBe(false);
      expect(popover.hidden).toBe(false);
      expect(onOpenCodex).not.toHaveBeenCalled();

      // 3. Another visible [role="dialog"] blocks [C] even when target is slider inside mixer
      const modal = new FakeElement('div');
      modal.setAttribute('role', 'dialog');
      activeDom.host.appendChild(modal);
      const modalEv = activeDom.dispatchWindowKey('c', { target: masterSlider });
      expect(modalEv.prevented).toBe(false);
      expect(onOpenCodex).not.toHaveBeenCalled();
      modal.hidden = true;

      // 4. Clicking topbar codexBtn (or child span), motionBtn, or muteBtn while mixer is open:
      //    pointerdown closes mixer SILENTLY (zero duplicate close-click sound before button click!)
      const codexBtn = activeDom.host.findByClass('nc-codex-btn')!;
      const codexChildSpan = codexBtn.children[0] ?? codexBtn;
      const motionBtn = activeDom.host.findByClass('nc-motion-btn')!;
      const topRightButtons = activeDom.host
        .findAll((el) => el.tagName === 'BUTTON')
        .filter((b) => b.className === 'nc-btn');
      const muteBtn = topRightButtons[topRightButtons.length - 1]!;

      // 4a. codexBtn child span mousedown -> click
      onUiSound.mockClear();
      onOpenCodex.mockClear();
      onCommitAudioPreferences.mockClear();
      activeDom.dispatchDocumentPointerDown(codexChildSpan);
      expect(popover.hidden).toBe(true);
      expect(onUiSound).not.toHaveBeenCalled();
      expect(onCommitAudioPreferences).toHaveBeenCalledTimes(1);
      codexBtn.dispatch('click');
      expect(onOpenCodex).toHaveBeenCalledTimes(1);
      expect(onUiSound).not.toHaveBeenCalled();

      // 4b. motionBtn mousedown -> click
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      onUiSound.mockClear();
      onToggleMotionMode.mockClear();
      activeDom.dispatchDocumentPointerDown(motionBtn);
      expect(popover.hidden).toBe(true);
      expect(onUiSound).not.toHaveBeenCalled();
      motionBtn.dispatch('click');
      expect(onToggleMotionMode).toHaveBeenCalledTimes(1);

      // 4c. muteBtn mousedown -> click
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      onUiSound.mockClear();
      onToggleMute.mockClear();
      activeDom.dispatchDocumentPointerDown(muteBtn);
      expect(popover.hidden).toBe(true);
      expect(onUiSound).not.toHaveBeenCalled();
      muteBtn.dispatch('click');
      expect(onToggleMute).toHaveBeenCalledTimes(1);

      // 4d. Clicking empty outside space STILL plays single 'focus' close click
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      onUiSound.mockClear();
      activeDom.dispatchDocumentPointerDown(activeDom.host);
      expect(popover.hidden).toBe(true);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
    } finally {
      hud.destroy();
    }

    // 5. isGlobalHotkeyBlocked('m' | 'c') blocks opening mixer via toggle AND yields both keys while mixer is open
    let blockKeys = true;
    const onBlockedMute = vi.fn();
    const onBlockedCodex = vi.fn();
    const onBlockedUiSound = vi.fn();
    const blockedHud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: onBlockedMute,
      onOpenCodex: onBlockedCodex,
      onUiSound: onBlockedUiSound,
      isGlobalHotkeyBlocked: () => blockKeys,
    });
    try {
      blockedHud.update(createPreviewViewModelSource('dungeon').getSnapshot(), { isPreview: false });
      const bToggle = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const bPopover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const bSlider = bPopover.findAll((el) => el.tagName === 'INPUT')[0]!;

      // Clicking toggle while blocked MUST NOT open mixer or play focus sound
      bToggle.dispatch('click');
      expect(bPopover.hidden).toBe(true);
      expect(bToggle.getAttribute('aria-expanded')).toBe('false');
      expect(onBlockedUiSound).not.toHaveBeenCalled();

      // Unblock -> clicking toggle opens mixer cleanly
      blockKeys = false;
      bToggle.dispatch('click');
      expect(bPopover.hidden).toBe(false);
      expect(bToggle.getAttribute('aria-expanded')).toBe('true');

      // Re-block while mixer is already open (e.g., pending offer / entrance lock arrives) -> m & c yield
      blockKeys = true;
      const mEv = activeDom.dispatchWindowKey('m', { target: bSlider });
      const cEv = activeDom.dispatchWindowKey('c', { target: bSlider });
      expect(mEv.prevented).toBe(false);
      expect(cEv.prevented).toBe(false);
      expect(bPopover.hidden).toBe(false);
      expect(onBlockedMute).not.toHaveBeenCalled();
      expect(onBlockedCodex).not.toHaveBeenCalled();

      // Unblock -> m & c execute cleanly
      blockKeys = false;
      const mAllowed = activeDom.dispatchWindowKey('m', { target: bSlider });
      expect(mAllowed.prevented).toBe(true);
      expect(onBlockedMute).toHaveBeenCalledTimes(1);
      const cAllowed = activeDom.dispatchWindowKey('c', { target: bSlider });
      expect(cAllowed.prevented).toBe(true);
      expect(bPopover.hidden).toBe(true);
      expect(onBlockedCodex).toHaveBeenCalledTimes(1);
    } finally {
      blockedHud.destroy();
    }
  });

  it('fires onUiSound("focus") once per real Tab/Shift+Tab focus step inside the open audio mixer popover while staying silent when closed, IME-composing, modified, or behind another dialog', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound,
    });
    try {
      hud.update(createPreviewViewModelSource('dungeon').getSnapshot(), { isPreview: false });
      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const sliders = popover.findAll((el) => el.tagName === 'INPUT');
      const closeBtn = popover.findByClass('nc-audio-mixer-close')!;
      const muteBtn = popover.findByClass('nc-audio-mixer-mute')!;
      expect(sliders.length).toBe(3);

      // Closed mixer stays completely silent on Tab
      const closedTab = activeDom.dispatchWindowKey('Tab', { code: 'Tab' });
      expect(closedTab.prevented).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();

      // Open mixer (focus lands on Master slider, 1 opening focus sound)
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(sliders[0]);
      onUiSound.mockClear();

      // Forward Tab across sliders & buttons (and wrap) fires 'focus' exactly once per step
      const t1 = activeDom.dispatchWindowKey('Tab', { code: 'Tab' });
      expect(t1.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sliders[1]);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      const t2 = activeDom.dispatchWindowKey('Tab', { code: 'Tab' });
      expect(t2.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sliders[2]);
      expect(onUiSound).toHaveBeenCalledTimes(2);

      // Shift+Tab reverses cleanly with 1 focus chirp
      const st1 = activeDom.dispatchWindowKey('Tab', { code: 'Tab', shiftKey: true });
      expect(st1.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sliders[1]);
      expect(onUiSound).toHaveBeenCalledTimes(3);

      // Shift+Tab from masterSlider (index 2) steps backward to closeBtn (index 1) with 1 focus chirp
      activeDom.docState.activeElement = sliders[0]!;
      const stBackToClose = activeDom.dispatchWindowKey('Tab', { code: 'Tab', shiftKey: true });
      expect(stBackToClose.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(closeBtn);
      expect(onUiSound).toHaveBeenCalledTimes(4);

      // Shift+Tab from first focusable (mixerMuteBtn, index 0) wraps to last focusable (ambienceSlider, index 4) with 1 focus chirp
      activeDom.docState.activeElement = muteBtn;
      const stActualWrap = activeDom.dispatchWindowKey('Tab', { code: 'Tab', shiftKey: true });
      expect(stActualWrap.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sliders[2]);
      expect(onUiSound).toHaveBeenCalledTimes(5);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Modifiers, IME composing, defaultPrevented, and higher visible dialog MUST stay silent
      onUiSound.mockClear();
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab', ctrlKey: true }).prevented).toBe(false);
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab', metaKey: true }).prevented).toBe(false);
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab', altKey: true }).prevented).toBe(false);
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab', isComposing: true }).prevented).toBe(false);
      expect(activeDom.dispatchWindowKey('Process', { code: 'Tab' }).prevented).toBe(false);
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab', defaultPrevented: true }).prevented).toBe(true);
      expect(onUiSound).not.toHaveBeenCalled();

      // Higher visible dialog blocks mixer Tab trap & stays silent
      const higherDialog = new FakeElement('div');
      higherDialog.setAttribute('role', 'dialog');
      activeDom.host.appendChild(higherDialog);
      const blockedTab = activeDom.dispatchWindowKey('Tab', { code: 'Tab' });
      expect(blockedTab.prevented).toBe(false);
      expect(onUiSound).not.toHaveBeenCalled();

      // Remove higher dialog -> code:'Tab' with empty key still traps & fires focus sound (R15 #2)
      higherDialog.hidden = true;
      activeDom.docState.activeElement = sliders[0]!;
      const codeOnlyTab = activeDom.dispatchWindowKey('', { code: 'Tab' });
      expect(codeOnlyTab.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sliders[1]);
      expect(onUiSound).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
    } finally {
      hud.destroy();
    }

    // isGlobalHotkeyBlocked('m') === true yields Tab while mixer is open (pre-DOM pending offer / battleEntrance lock, R15 #2)
    let blockMixerHotkeys = false;
    const onBlockedTabSound = vi.fn();
    const blockedHud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: onBlockedTabSound,
      isGlobalHotkeyBlocked: () => blockMixerHotkeys,
    });
    try {
      blockedHud.update(createPreviewViewModelSource('dungeon').getSnapshot(), { isPreview: false });
      const bToggle = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const bPopover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const bSliders = bPopover.findAll((el) => el.tagName === 'INPUT');
      bToggle.dispatch('click');
      expect(bPopover.hidden).toBe(false);
      onBlockedTabSound.mockClear();

      blockMixerHotkeys = true;
      activeDom.docState.activeElement = bSliders[0]!;
      const yieldedTab = activeDom.dispatchWindowKey('Tab', { code: 'Tab' });
      expect(yieldedTab.prevented).toBe(false);
      expect(activeDom.docState.activeElement).toBe(bSliders[0]);
      expect(onBlockedTabSound).not.toHaveBeenCalled();

      blockMixerHotkeys = false;
      const resumedTab = activeDom.dispatchWindowKey('Tab', { code: 'Tab' });
      expect(resumedTab.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(bSliders[1]);
      expect(onBlockedTabSound).toHaveBeenCalledTimes(1);
      expect(onBlockedTabSound).toHaveBeenLastCalledWith('focus');
    } finally {
      blockedHud.destroy();
    }
  });

  it('R19 #3 (P1): survives globalThis.document = null, throwing document.activeElement getter, and throwing focus()/blur() while cycling Tab and closing mixer cleanly', () => {
    activeDom = installFakeDom();
    const origDoc = globalThis.document;
    (activeDom.host as unknown as { ownerDocument: unknown }).ownerDocument = origDoc;
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider, sfxSlider, ambienceSlider] = popover.findAll(
        (el) => el.tagName === 'INPUT',
      );
      expect(masterSlider).toBeDefined();
      expect(sfxSlider).toBeDefined();
      expect(ambienceSlider).toBeDefined();

      // 1. Open mixer -> set globalThis.document = null -> Tab cycles focus & setMixerOpen(false) closes cleanly with 0 throws
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      try {
        (globalThis as unknown as { document: unknown }).document = null;
        let tabRes: { prevented: boolean; stopped: boolean; immediateStopped: boolean } | null = null;
        expect(() => {
          tabRes = activeDom!.dispatchWindowKey('Tab', { code: 'Tab', target: null });
        }).not.toThrow();
        expect(tabRes!.prevented).toBe(true);
        // Falls back to container.ownerDocument.activeElement (masterSlider) -> advances to sfxSlider
        expect(activeDom.docState.activeElement).toBe(sfxSlider);

        expect(() => hud.closeMixer?.()).not.toThrow();
        expect(popover.hidden).toBe(true);
        expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
        expect(activeDom.docState.activeElement).toBeNull();
      } finally {
        (globalThis as unknown as { document: unknown }).document = origDoc;
      }

      // 2. Open mixer -> globalThis.document with throwing activeElement getter -> Tab cycles & closeMixer() closes with 0 throws
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      const throwingDoc = {
        get activeElement() {
          throw new Error('document.activeElement getter boom');
        },
      };
      try {
        (globalThis as unknown as { document: unknown }).document = throwingDoc;
        let tabRes: { prevented: boolean; stopped: boolean; immediateStopped: boolean } | null = null;
        expect(() => {
          tabRes = activeDom!.dispatchWindowKey('Tab', { code: 'Tab', target: masterSlider });
        }).not.toThrow();
        expect(tabRes!.prevented).toBe(true);
        expect(activeDom.docState.activeElement).toBe(sfxSlider);

        expect(() => hud.closeMixer?.()).not.toThrow();
        expect(popover.hidden).toBe(true);
        expect(activeDom.docState.activeElement).toBeNull();
      } finally {
        (globalThis as unknown as { document: unknown }).document = origDoc;
      }

      // 3. Throwing focus() and blur() methods on mixer controls must NEVER throw during open, Tab, Escape, or closeMixer()
      const origMasterFocus = masterSlider!.focus.bind(masterSlider);
      const origSfxFocus = sfxSlider!.focus.bind(sfxSlider);
      const origToggleFocus = toggleBtn.focus.bind(toggleBtn);
      const origAmbBlur = ambienceSlider!.blur.bind(ambienceSlider);
      try {
        masterSlider!.focus = () => {
          throw new Error('master focus boom');
        };
        sfxSlider!.focus = () => {
          throw new Error('sfx focus boom');
        };
        toggleBtn.focus = () => {
          throw new Error('toggle focus boom');
        };
        ambienceSlider!.blur = () => {
          throw new Error('ambience blur boom');
        };

        expect(() => toggleBtn.dispatch('click')).not.toThrow();
        expect(popover.hidden).toBe(false);

        activeDom.docState.activeElement = masterSlider!;
        expect(() =>
          activeDom!.dispatchWindowKey('Tab', { code: 'Tab', target: masterSlider }),
        ).not.toThrow();

        activeDom.docState.activeElement = ambienceSlider!;
        expect(() =>
          activeDom!.dispatchWindowKey('Escape', { code: 'Escape', target: ambienceSlider }),
        ).not.toThrow();
        expect(popover.hidden).toBe(true);

        expect(() => toggleBtn.dispatch('click')).not.toThrow();
        activeDom.docState.activeElement = ambienceSlider!;
        expect(() => hud.closeMixer?.()).not.toThrow();
        expect(popover.hidden).toBe(true);
      } finally {
        masterSlider!.focus = origMasterFocus;
        sfxSlider!.focus = origSfxFocus;
        toggleBtn.focus = origToggleFocus;
        ambienceSlider!.blur = origAmbBlur;
      }
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
      hud.destroy();
    }
  });

  it('R19 #3 (P1): ignores CSS-hidden (inline/computed display:none or visibility:hidden) and aria-hidden="true" sibling [role="dialog"] elements so mixer opens and handles Tab/Escape', () => {
    activeDom = installFakeDom();
    const origGetComputedStyle = (window as unknown as { getComputedStyle?: unknown })
      .getComputedStyle;
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      // 1. Inline style="display:none" sibling dialog
      const displayNoneDlg = new FakeElement('div');
      displayNoneDlg.setAttribute('role', 'dialog');
      displayNoneDlg.style.display = 'none';
      activeDom.host.appendChild(displayNoneDlg);

      // 2. Inline style="visibility:hidden" sibling dialog
      const visibilityHiddenDlg = new FakeElement('div');
      visibilityHiddenDlg.setAttribute('role', 'dialog');
      visibilityHiddenDlg.style.visibility = 'hidden';
      activeDom.host.appendChild(visibilityHiddenDlg);

      // 3. aria-hidden="true" sibling dialog
      const ariaHiddenDlg = new FakeElement('div');
      ariaHiddenDlg.setAttribute('role', 'dialog');
      ariaHiddenDlg.setAttribute('aria-hidden', 'true');
      activeDom.host.appendChild(ariaHiddenDlg);

      // 4. Inline wrapper hidden by style.display='none' wrapping an inner dialog
      const hiddenWrapper = new FakeElement('div');
      hiddenWrapper.style.display = 'none';
      const wrappedDlg = new FakeElement('div');
      wrappedDlg.setAttribute('role', 'dialog');
      hiddenWrapper.appendChild(wrappedDlg);
      activeDom.host.appendChild(hiddenWrapper);

      // 5. Inline style.display throws while style.visibility === 'hidden' (independent try/catch)
      const inlineThrowVisHiddenDlg = new FakeElement('div');
      inlineThrowVisHiddenDlg.setAttribute('role', 'dialog');
      Object.defineProperty(inlineThrowVisHiddenDlg, 'style', {
        configurable: true,
        value: {
          get display() {
            throw new Error('inline display boom');
          },
          visibility: 'hidden',
        },
      });
      activeDom.host.appendChild(inlineThrowVisHiddenDlg);

      // 6. Computed display:none dialog & computed throwing display + visibility:hidden dialog
      const computedDisplayNoneDlg = new FakeElement('div');
      computedDisplayNoneDlg.setAttribute('role', 'dialog');
      activeDom.host.appendChild(computedDisplayNoneDlg);

      const computedThrowVisHiddenDlg = new FakeElement('div');
      computedThrowVisHiddenDlg.setAttribute('role', 'dialog');
      activeDom.host.appendChild(computedThrowVisHiddenDlg);

      // 7. Computed-hidden ancestor wrapper around a visible child dialog
      const computedHiddenParent = new FakeElement('div');
      const computedWrappedDlg = new FakeElement('div');
      computedWrappedDlg.setAttribute('role', 'dialog');
      computedHiddenParent.appendChild(computedWrappedDlg);
      activeDom.host.appendChild(computedHiddenParent);

      (window as unknown as { getComputedStyle: (el: unknown) => unknown }).getComputedStyle = (
        el: unknown,
      ) => {
        if (el === computedDisplayNoneDlg || el === computedHiddenParent) {
          return { display: 'none', visibility: 'visible' };
        }
        if (el === computedThrowVisHiddenDlg) {
          return {
            get display() {
              throw new Error('computed display boom');
            },
            visibility: 'hidden',
          };
        }
        return { display: 'block', visibility: 'visible' };
      };

      // None of the hidden dialogs may block opening the mixer!
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      // hud.update() keeps mixer open
      hud.update(snap, { isPreview: false });
      expect(popover.hidden).toBe(false);

      // Mixer Tab cycles focus normally
      const tabRes = activeDom.dispatchWindowKey('Tab', { code: 'Tab' });
      expect(tabRes.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);

      // Mixer Escape closes cleanly
      const escRes = activeDom.dispatchWindowKey('Escape', { code: 'Escape' });
      expect(escRes.prevented).toBe(true);
      expect(popover.hidden).toBe(true);

      // Performance invariant: when no other [role="dialog"] exists (only non-dialog siblings),
      // window.getComputedStyle is called 0 times on hud.update() and Tab!
      for (const dlg of [
        displayNoneDlg,
        visibilityHiddenDlg,
        ariaHiddenDlg,
        hiddenWrapper,
        inlineThrowVisHiddenDlg,
        computedDisplayNoneDlg,
        computedThrowVisHiddenDlg,
        computedHiddenParent,
      ]) {
        dlg.remove();
      }
      const nonDialogSibling = new FakeElement('div');
      nonDialogSibling.appendChild(new FakeElement('span'));
      activeDom.host.appendChild(nonDialogSibling);

      const computedSpy = vi.fn(() => ({ display: 'block', visibility: 'visible' }));
      (window as unknown as { getComputedStyle: unknown }).getComputedStyle = computedSpy;
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      computedSpy.mockClear();
      hud.update(snap, { isPreview: false });
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab' }).prevented).toBe(true);
      expect(computedSpy).toHaveBeenCalledTimes(0);
    } finally {
      if (origGetComputedStyle === undefined) {
        Reflect.deleteProperty(window, 'getComputedStyle');
      } else {
        (window as unknown as { getComputedStyle: unknown }).getComputedStyle = origGetComputedStyle;
      }
      hud.destroy();
    }
  });

  it('R19 #3 (P1): yields Tab/Escape and blocks mixer open when activeElement is inside a visible external [role="dialog"] outside container (e.g. on document.body)', () => {
    activeDom = installFakeDom();
    const onToggleMute = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider, sfxSlider] = popover.findAll((el) => el.tagName === 'INPUT');

      // Mount an external [role="dialog"] on a separate body tree outside activeDom.host (container)
      const externalBody = new FakeElement('body');
      const externalWrapper = new FakeElement('div');
      const externalDialog = new FakeElement('div');
      externalDialog.setAttribute('role', 'dialog');
      const externalBtn = new FakeButtonElement();
      externalDialog.appendChild(externalBtn);
      externalWrapper.appendChild(externalDialog);
      externalBody.appendChild(externalWrapper);
      (document as unknown as { body: FakeElement }).body = externalBody;

      // Open mixer while focus is inside mixerPopover (must NOT self-block)
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.docState.activeElement).toBe(masterSlider);
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab' }).prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);

      // Focus moves into the visible external dialog outside container -> mixer Tab & Escape MUST yield
      externalBtn.focus();
      const tabYield = activeDom.dispatchWindowKey('Tab', { code: 'Tab', target: externalBtn });
      expect(tabYield.prevented).toBe(false);
      expect(tabYield.stopped).toBe(false);
      expect(activeDom.docState.activeElement).toBe(externalBtn);

      const escYield = activeDom.dispatchWindowKey('Escape', { code: 'Escape', target: externalBtn });
      expect(escYield.prevented).toBe(false);
      expect(escYield.stopped).toBe(false);
      expect(popover.hidden).toBe(false);

      // Next hud.update() auto-closes mixer without stealing focus from external dialog
      hud.update(snap, { isPreview: false });
      expect(popover.hidden).toBe(true);
      expect(activeDom.docState.activeElement).toBe(externalBtn);

      // Attempting to re-open mixer while external dialog is visible & focused MUST be refused
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(true);

      // Hiding an ancestor of the external dialog restores mixer open / Tab / Escape
      externalWrapper.style.display = 'none';
      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(activeDom.dispatchWindowKey('Tab', { code: 'Tab' }).prevented).toBe(true);
      expect(activeDom.dispatchWindowKey('Escape', { code: 'Escape' }).prevented).toBe(true);
      expect(popover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('R19 #3 (P1): hostile throwing sibling dialog getters (hidden/getAttribute/style/closest/children/parentNode/getComputedStyle/querySelectorAll) cause 0 uncaught throws', () => {
    activeDom = installFakeDom();
    const origGetComputedStyle = (window as unknown as { getComputedStyle?: unknown })
      .getComputedStyle;
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;

      // Mount hostile sibling elements whose getters all throw
      const hostileHidden = new FakeElement('div');
      Object.defineProperty(hostileHidden, 'hidden', {
        configurable: true,
        get() {
          throw new Error('hostile hidden boom');
        },
      });
      activeDom.host.appendChild(hostileHidden);

      const hostileGetAttr = new FakeElement('div');
      hostileGetAttr.getAttribute = () => {
        throw new Error('hostile getAttribute boom');
      };
      activeDom.host.appendChild(hostileGetAttr);

      const hostileStyle = new FakeElement('div');
      Object.defineProperty(hostileStyle, 'style', {
        configurable: true,
        get() {
          throw new Error('hostile style boom');
        },
      });
      activeDom.host.appendChild(hostileStyle);

      const hostileChildren = new FakeElement('div');
      Object.defineProperty(hostileChildren, 'children', {
        configurable: true,
        get() {
          throw new Error('hostile children boom');
        },
      });
      activeDom.host.appendChild(hostileChildren);

      // Hostile dialog whose closest() and parentNode throw
      const hostileDialog = new FakeElement('div');
      hostileDialog.setAttribute('role', 'dialog');
      // Hide via aria-hidden so mixer can still open while hostileDialog is inspected
      hostileDialog.setAttribute('aria-hidden', 'true');
      activeDom.host.appendChild(hostileDialog);
      hostileDialog.closest = () => {
        throw new Error('hostile closest boom');
      };
      Object.defineProperty(hostileDialog, 'parentNode', {
        configurable: true,
        get() {
          throw new Error('hostile parentNode boom');
        },
      });

      // Also mount a visible hostile dialog whose closest() throws and getComputedStyle throws
      const hostileVisibleDialog = new FakeElement('div');
      hostileVisibleDialog.setAttribute('role', 'dialog');
      hostileVisibleDialog.closest = () => {
        throw new Error('hostile visible closest boom');
      };
      activeDom.host.appendChild(hostileVisibleDialog);

      (window as unknown as { getComputedStyle: () => never }).getComputedStyle = () => {
        throw new Error('hostile getComputedStyle boom');
      };

      // setMixerOpen(true), update, Tab, Escape, pointerdown must all produce 0 uncaught throws
      expect(() => toggleBtn.dispatch('click')).not.toThrow();
      expect(() => hud.update(snap, { isPreview: false })).not.toThrow();
      expect(() => activeDom!.dispatchWindowKey('Tab', { code: 'Tab' })).not.toThrow();
      expect(() => activeDom!.dispatchWindowKey('Escape', { code: 'Escape' })).not.toThrow();
      expect(() => activeDom!.dispatchDocumentPointerDown(activeDom!.host)).not.toThrow();

      // Hide the visible hostile dialog -> mixer opens cleanly despite all other throwing siblings
      hostileVisibleDialog.style.display = 'none';
      expect(() => toggleBtn.dispatch('click')).not.toThrow();
      expect(popover.hidden).toBe(false);
      expect(() => activeDom!.dispatchWindowKey('Tab', { code: 'Tab' })).not.toThrow();
      expect(() => activeDom!.dispatchWindowKey('Escape', { code: 'Escape' })).not.toThrow();
      expect(popover.hidden).toBe(true);
    } finally {
      if (origGetComputedStyle === undefined) {
        Reflect.deleteProperty(window, 'getComputedStyle');
      } else {
        (window as unknown as { getComputedStyle: unknown }).getComputedStyle = origGetComputedStyle;
      }
      hud.destroy();
    }

    // Hostile container whose .children and .querySelectorAll / dialogs[i] throw -> 0 uncaught throws
    const innerHost = new FakeElement('div');
    const throwingContainer = {
      get children() {
        throw new Error('container.children boom');
      },
      appendChild: (node: FakeElement) => innerHost.appendChild(node),
      querySelectorAll: () => ({
        get length() {
          return 1;
        },
        get 0() {
          throw new Error('dialogs[0] boom');
        },
      }),
    };
    const hud2 = mountHud(throwingContainer as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud2.update(snap, { isPreview: false });
      const toggleBtn2 = innerHost.findByClass('nc-audio-mixer-toggle')!;
      const popover2 = innerHost.findByClass('nc-audio-mixer-popover')!;
      expect(() => toggleBtn2.dispatch('click')).not.toThrow();
      expect(popover2.hidden).toBe(false);
      expect(() => activeDom!.dispatchWindowKey('Tab', { code: 'Tab' })).not.toThrow();
      expect(() => activeDom!.dispatchWindowKey('Escape', { code: 'Escape' })).not.toThrow();
      expect(popover2.hidden).toBe(true);
    } finally {
      hud2.destroy();
    }
  });

  it('R20 #1 (P1) & #2 (P2): blurs cross-realm activeElement inside mixerPopover even when HTMLElement is defined, and survives hostile throwing event.target in isEditableEventTarget', () => {
    activeDom = installFakeDom();
    const origHtmlElement = (globalThis as unknown as { HTMLElement?: unknown }).HTMLElement;
    const onToggleMute = vi.fn();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute,
      onUiSound,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const [masterSlider] = popover.findAll((el) => el.tagName === 'INPUT');
      expect(masterSlider).toBeDefined();

      // R20 #1 (P1): Simulate a real-browser/cross-realm HTMLElement constructor where activeEl is NOT instanceof global HTMLElement
      class OtherRealmHtmlElement {}
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = OtherRealmHtmlElement;

      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      activeDom.docState.activeElement = masterSlider!;
      const blurSpy = vi.spyOn(masterSlider!, 'blur');

      // Closing mixer via closeMixer() (no restoreFocus) MUST still blur cross-realm activeElement inside popover!
      hud.closeMixer?.();
      expect(popover.hidden).toBe(true);
      expect(blurSpy).toHaveBeenCalledTimes(1);
      expect(activeDom.docState.activeElement).toBeNull();

      // R20 #2 (P2): Hostile event.target whose tagName, isContentEditable, and HTMLElement[Symbol.hasInstance] throw
      const throwingCtor = {
        [Symbol.hasInstance]() {
          throw new Error('HTMLElement hasInstance boom');
        },
      };
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = throwingCtor;

      const hostileTarget = {
        get tagName() {
          throw new Error('target.tagName boom');
        },
        get isContentEditable() {
          throw new Error('target.isContentEditable boom');
        },
      };

      expect(() =>
        activeDom!.dispatchWindowKey('m', { code: 'KeyM', target: hostileTarget }),
      ).not.toThrow();
      expect(onToggleMute).toHaveBeenCalledTimes(1);

      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);
      expect(() =>
        activeDom!.dispatchWindowKey('Escape', { code: 'Escape', target: hostileTarget }),
      ).not.toThrow();
      expect(popover.hidden).toBe(true);

      // Independent tagName throw must STILL recognize isContentEditable === true (and vice versa)
      const editableThrowingTag = {
        get tagName() {
          throw new Error('tagName boom');
        },
        isContentEditable: true,
      };
      onToggleMute.mockClear();
      expect(() =>
        activeDom!.dispatchWindowKey('m', { code: 'KeyM', target: editableThrowingTag }),
      ).not.toThrow();
      expect(onToggleMute).not.toHaveBeenCalled();

      const inputThrowingEditable = {
        tagName: 'input',
        get isContentEditable() {
          throw new Error('isContentEditable boom');
        },
      };
      expect(() =>
        activeDom!.dispatchWindowKey('m', { code: 'KeyM', target: inputThrowingEditable }),
      ).not.toThrow();
      expect(onToggleMute).not.toHaveBeenCalled();
    } finally {
      if (origHtmlElement === undefined) {
        Reflect.deleteProperty(globalThis, 'HTMLElement');
      } else {
        (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = origHtmlElement;
      }
      hud.destroy();
    }
  });

  it('R21-1 (P1) & R103-4: HUD destroy() detaches global window/document listeners, cancels RAFs, releases canvases, and detaches root/relicToastLayer via parentNode.removeChild fallback even when child removeEventListener throws, document is null, or .remove throws/is absent', () => {
    // Subcase A: live document + throwing child removeEventListener + throwing canvas + throwing/missing .remove()
    activeDom = installFakeDom();
    const cancelledRafIds: number[] = [];
    let nextRafId = 101;
    const winRef = window as unknown as {
      requestAnimationFrame?: (cb: () => void) => number;
      cancelAnimationFrame?: (id: number) => void;
    };
    winRef.requestAnimationFrame = () => {
      const id = nextRafId;
      nextRafId += 1;
      return id;
    };
    winRef.cancelAnimationFrame = (id: number) => {
      cancelledRafIds.push(id);
    };

    const onSelectPartySlot = vi.fn();
    const onOpenCodex = vi.fn();
    const onToggleMute = vi.fn();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onSelectPartySlot,
      onOpenCodex,
      onToggleMute,
      onUiSound,
    });

    const snap = createPreviewViewModelSource('battle').getSnapshot();
    hud.update(snap, { isPreview: false });

    // Schedule a pending resize RAF via window resize listener
    for (const entry of [...activeDom.windowListeners]) {
      if (entry.type === 'resize') {
        entry.listener({});
      }
    }
    expect(nextRafId).toBeGreaterThan(101);
    expect(activeDom.windowListeners.some((l) => l.type === 'keydown')).toBe(true);
    expect(activeDom.windowListeners.some((l) => l.type === 'resize')).toBe(true);
    expect(activeDom.documentListeners.some((l) => l.type === 'mousedown')).toBe(true);

    // Sabotage first party slot button's removeEventListener (first child listener removed in destroy)
    const partyButtons = activeDom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    expect(partyButtons.length).toBeGreaterThan(0);
    const firstSlotBtn = partyButtons[0]!;
    firstSlotBtn.removeEventListener = () => {
      throw new Error('slot button removeEventListener boom');
    };

    // Sabotage minimap canvas width setter while checking other canvases still release
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    Object.defineProperty(minimapCanvas, 'width', {
      configurable: true,
      get() {
        return 120;
      },
      set() {
        throw new Error('minimapCanvas.width boom');
      },
    });
    const otherCanvases = activeDom.host
      .findAll((el) => el.tagName === 'CANVAS')
      .filter((c) => c !== minimapCanvas);
    for (const c of otherCanvases) {
      c.width = 48;
      c.height = 48;
    }

    // Sabotage root.remove (throws) and relicToastLayer.remove (absent) -> must fall back to parentNode.removeChild
    const rootEl = activeDom.host.findByClass('nc-hud')!;
    const toastLayerEl = activeDom.host.findByClass('nc-relic-toast-layer')!;
    expect(activeDom.host.children.includes(rootEl)).toBe(true);
    expect(activeDom.host.children.includes(toastLayerEl)).toBe(true);
    rootEl.remove = () => {
      throw new Error('root.remove boom');
    };
    (toastLayerEl as unknown as { remove?: unknown }).remove = undefined;

    expect(() => hud.destroy()).not.toThrow();
    expect(activeDom.windowListeners.filter((l) => l.type === 'keydown')).toHaveLength(0);
    expect(activeDom.windowListeners.filter((l) => l.type === 'resize')).toHaveLength(0);
    expect(activeDom.documentListeners.filter((l) => l.type === 'mousedown')).toHaveLength(0);
    expect(cancelledRafIds.length).toBeGreaterThan(0);
    for (const c of otherCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    expect(activeDom.host.children.includes(rootEl)).toBe(false);
    expect(activeDom.host.children.includes(toastLayerEl)).toBe(false);

    // R22-2 / R22-6: sabotaged child listener that failed to detach must be a strict no-op after destroy()
    onSelectPartySlot.mockClear();
    onUiSound.mockClear();
    firstSlotBtn.disabled = false;
    firstSlotBtn.dispatch('click');
    expect(
      onSelectPartySlot,
      'R22-2: sabotaged party slot button must not invoke handlers after hud.destroy()',
    ).not.toHaveBeenCalled();

    // Subcase B: global document === null during destroy() must NOT throw or leak window listeners / DOM nodes,
    // AND when document is restored, retained mousedown listener must be a strict no-op (R22-2)
    activeDom.restore();
    activeDom = installFakeDom();
    const origDoc = globalThis.document;
    const onToggleMute2 = vi.fn();
    const onOpenCodex2 = vi.fn();
    const onUiSound2 = vi.fn();
    const hud2 = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: onToggleMute2,
      onOpenCodex: onOpenCodex2,
      onUiSound: onUiSound2,
    });
    try {
      hud2.update(snap, { isPreview: false });
      const root2 = activeDom.host.findByClass('nc-hud')!;
      const toast2 = activeDom.host.findByClass('nc-relic-toast-layer')!;
      const mixerToggle2 = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover2 = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      // R23-6: open mixer BEFORE destroy() so teardown actually closes open state under document === null
      mixerToggle2.dispatch('click');
      expect(mixerPopover2.hidden).toBe(false);
      (globalThis as unknown as { document: unknown }).document = null;

      expect(() => hud2.destroy()).not.toThrow();
      expect(mixerPopover2.hidden).toBe(true);
      expect(activeDom.windowListeners.filter((l) => l.type === 'keydown')).toHaveLength(0);
      expect(activeDom.windowListeners.filter((l) => l.type === 'resize')).toHaveLength(0);
      expect(activeDom.host.children.includes(root2)).toBe(false);
      expect(activeDom.host.children.includes(toast2)).toBe(false);

      (globalThis as unknown as { document: unknown }).document = origDoc;
      onUiSound2.mockClear();
      for (const entry of [...activeDom.documentListeners]) {
        if (entry.type === 'mousedown') {
          entry.listener({ target: activeDom.host });
        }
      }
      expect(onUiSound2).not.toHaveBeenCalled();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }

    // Subcase C (R22-2 / R23-6): sabotaging window.removeEventListener & non-short-circuited child removeEventListener
    // leaves zombie listeners physically attached, yet every post-destroy event dispatch must be a strict no-op
    activeDom.restore();
    activeDom = installFakeDom();
    const origWinRemove = window.removeEventListener;
    const onToggleMute3 = vi.fn();
    const onOpenCodex3 = vi.fn();
    const onManualSave3 = vi.fn();
    const onUseSkill3 = vi.fn();
    const onSelectRelic3 = vi.fn();
    const onUiSound3 = vi.fn();
    const hud3 = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: onToggleMute3,
      onOpenCodex: onOpenCodex3,
      onManualSave: onManualSave3,
      onUseSkill: onUseSkill3,
      onSelectRelic: onSelectRelic3,
      onUiSound: onUiSound3,
    });
    try {
      hud3.update(snap, { isPreview: false });
      const root3 = activeDom.host.findByClass('nc-hud')!;
      const toast3 = activeDom.host.findByClass('nc-relic-toast-layer')!;
      const mixerToggle3 = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const codexBtn3 = activeDom.host.findByClass('nc-codex-btn')!;
      const muteBtn3 = activeDom.host
        .findAll((el) => el.tagName === 'BUTTON')
        .find((b) => (b.getAttribute('aria-label') ?? '').includes('静音') || b.textContent.includes('音'))!;
      const saveBtn3 = activeDom.host.findByClass('nc-save-pill')!;
      const skillBtn3 = activeDom.host.findAll((el) => el.tagName === 'BUTTON' && el.dataset.skillSlot !== undefined)[0]!;
      const relicList3 = activeDom.host.findByClass('nc-relic-list')!;
      const relicBtn3 = relicList3.findAll((el) => el.tagName === 'BUTTON')[0] ?? null;
      expect(muteBtn3).toBeDefined();
      expect(saveBtn3).toBeDefined();
      expect(skillBtn3).toBeDefined();
      expect(relicBtn3, 'R24-5: fixture must include a rendered relic button').not.toBeNull();
      window.removeEventListener = () => {
        throw new Error('window.removeEventListener boom');
      };
      for (const el of [mixerToggle3, codexBtn3, muteBtn3, saveBtn3, skillBtn3, relicList3]) {
        el.removeEventListener = () => {
          throw new Error('child removeEventListener boom');
        };
      }

      expect(() => hud3.destroy()).not.toThrow();
      expect(activeDom.host.children.includes(root3)).toBe(false);
      expect(activeDom.host.children.includes(toast3)).toBe(false);

      onToggleMute3.mockClear();
      onOpenCodex3.mockClear();
      onManualSave3.mockClear();
      onUseSkill3.mockClear();
      onSelectRelic3.mockClear();
      onUiSound3.mockClear();
      const postDestroyC = activeDom.dispatchWindowKey('c');
      const postDestroyM = activeDom.dispatchWindowKey('m');
      expect(postDestroyC.prevented).toBe(false);
      expect(postDestroyM.prevented).toBe(false);
      mixerToggle3.dispatch('click');
      codexBtn3.dispatch('click');
      muteBtn3.dispatch('click');
      saveBtn3.dispatch('click');
      skillBtn3.dispatch('click');
      relicList3.dispatch('click', { target: relicBtn3! });
      expect(onOpenCodex3).not.toHaveBeenCalled();
      expect(onToggleMute3).not.toHaveBeenCalled();
      expect(onManualSave3).not.toHaveBeenCalled();
      expect(onUseSkill3).not.toHaveBeenCalled();
      expect(onSelectRelic3).not.toHaveBeenCalled();
      expect(onUiSound3).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener = origWinRemove;
    }
  });

  it('R21-6 (P2): mixer Tab trap resolves cross-realm focused sfxSliderRow.input even when event.target is a parent-realm HTMLElement (never resets to mixerFocusables[0])', () => {
    activeDom = installFakeDom();
    const origHtmlElement = (globalThis as unknown as { HTMLElement?: unknown }).HTMLElement;
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound,
    });

    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const toggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const popover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const sliders = popover.findAll((el) => el.tagName === 'INPUT');
      expect(sliders).toHaveLength(3);
      const [masterSlider, sfxSlider, ambienceSlider] = sliders;

      toggleBtn.dispatch('click');
      expect(popover.hidden).toBe(false);

      // Simulate parent-realm global HTMLElement while mixer controls come from another realm (iframe/jsdom)
      class ParentRealmHtmlElement {}
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ParentRealmHtmlElement;
      const parentRealmBody = new ParentRealmHtmlElement();
      expect(parentRealmBody instanceof (globalThis.HTMLElement as unknown as typeof ParentRealmHtmlElement)).toBe(true);
      expect(sfxSlider instanceof (globalThis.HTMLElement as unknown as typeof ParentRealmHtmlElement)).toBe(false);

      // Focus is on sfxSlider (index 3), while event.target is parent-realm document.body
      activeDom.docState.activeElement = sfxSlider!;
      onUiSound.mockClear();

      const fwd = activeDom.dispatchWindowKey('Tab', {
        code: 'Tab',
        target: parentRealmBody,
      });
      expect(fwd.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(ambienceSlider);
      expect(onUiSound).toHaveBeenCalledWith('focus');

      // Shift+Tab from ambienceSlider (index 4) with parent-realm target moves back to sfxSlider (index 3)
      const back = activeDom.dispatchWindowKey('Tab', {
        code: 'Tab',
        shiftKey: true,
        target: parentRealmBody,
      });
      expect(back.prevented).toBe(true);
      expect(activeDom.docState.activeElement).toBe(sfxSlider);

      // Shift+Tab from sfxSlider (index 3) moves back to masterSlider (index 2)
      activeDom.dispatchWindowKey('Tab', {
        code: 'Tab',
        shiftKey: true,
        target: parentRealmBody,
      });
      expect(activeDom.docState.activeElement).toBe(masterSlider);

      // Fallback when doc.activeElement is null and event.target is cross-realm sfxSlider -> advances to ambienceSlider
      activeDom.docState.activeElement = null;
      activeDom.dispatchWindowKey('Tab', {
        code: 'Tab',
        target: sfxSlider,
      });
      expect(activeDom.docState.activeElement).toBe(ambienceSlider);
    } finally {
      if (origHtmlElement === undefined) {
        Reflect.deleteProperty(globalThis, 'HTMLElement');
      } else {
        (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = origHtmlElement;
      }
      hud.destroy();
    }
  });

  it('R23-1 (P1) & R23-5 (P2): HUD relic/synergy/skill/party delegation survives null/throwing DOM constructors, Text/cross-realm targets & boundary wrapping, and cycleSkillInspect() is a pure no-op after destroy()', () => {
    activeDom = installFakeDom();
    const origEl = (globalThis as unknown as { Element?: unknown }).Element;
    const origHtml = (globalThis as unknown as { HTMLElement?: unknown }).HTMLElement;
    const origBtn = (globalThis as unknown as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    const origNode = (globalThis as unknown as { Node?: unknown }).Node;

    const onSelectRelic = vi.fn();
    const onUiSound = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onSelectRelic,
      onUiSound,
    });

    try {
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      const snapWithSynergy: UiViewModel = {
        ...baseSnap,
        relicSynergies: [
          {
            tag: 'bond',
            label: '结契',
            count: 2,
            tier: 1,
            nextThreshold: 3,
            pillLabel: '✦ 结契 2件',
            activeBonusSummary: '结契率 +6%',
            nextBonusSummary: '首次结契失败不激怒',
            tooltip: '结契共鸣：结契率 +6%',
          },
        ],
      };
      hud.update(snapWithSynergy, { isPreview: false });

      const relicList = activeDom.host.findByClass('nc-relic-list')!;
      const synergyStrip = activeDom.host.findByClass('nc-synergy-strip')!;
      const battleActions = activeDom.host.findByClass('nc-battle-actions')!;
      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const skillPopover = activeDom.host.findByClass('nc-skill-popover')!;
      const skillInspectBtn = activeDom.host.findByClass('nc-skill-inspect-btn')!;
      const relicBtn = relicList.findAll((el) => el.tagName === 'BUTTON')[0]!;
      const synergyBtn = synergyStrip.findAll((el) => el.tagName === 'BUTTON')[0]!;
      const skillBtn = battleActions.findAll((el) => el.dataset.skillSlot !== undefined)[0]!;
      const partySlotBtn = partyStrip.findAll((el) => el.classList.contains('nc-party-slot'))[0]!;
      expect(relicBtn).toBeDefined();
      expect(synergyBtn).toBeDefined();
      expect(skillBtn).toBeDefined();
      expect(partySlotBtn).toBeDefined();

      // 1. Null globals (typeof null === 'object' !== 'undefined') + Text nodes inside relic/synergy
      (globalThis as unknown as { Element: unknown }).Element = null;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = null;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = null;
      (globalThis as unknown as { Node: unknown }).Node = null;

      const relicTextNode = { nodeType: 3, parentElement: relicBtn, parentNode: relicBtn };
      onSelectRelic.mockClear();
      onUiSound.mockClear();
      expect(() => relicList.dispatch('click', { target: relicTextNode })).not.toThrow();
      expect(onSelectRelic).toHaveBeenCalledTimes(1);
      expect(onUiSound).toHaveBeenCalledWith('focus');

      const synergyTextNode = { nodeType: 3, parentElement: synergyBtn, parentNode: synergyBtn };
      onUiSound.mockClear();
      expect(() => synergyStrip.dispatch('click', { target: synergyTextNode })).not.toThrow();
      expect(onUiSound).toHaveBeenCalledWith('focus');

      // 2. Throwing callable [Symbol.hasInstance] on all 4 constructors + Text/cross-realm skill/party hover
      class ThrowingDomCtor {
        public static [Symbol.hasInstance](): boolean {
          throw new Error('hasInstance boom');
        }
      }
      (globalThis as unknown as { Element: unknown }).Element = ThrowingDomCtor;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = ThrowingDomCtor;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = ThrowingDomCtor;
      (globalThis as unknown as { Node: unknown }).Node = ThrowingDomCtor;

      const skillTextNode = { nodeType: 3, parentElement: skillBtn, parentNode: skillBtn };
      expect(() => battleActions.dispatch('mouseover', { target: skillTextNode })).not.toThrow();
      expect(skillPopover.hidden).toBe(false);

      const partyTextNode = { nodeType: 3, parentElement: partySlotBtn, parentNode: partySlotBtn };
      expect(() => partyStrip.dispatch('mouseover', { target: partyTextNode })).not.toThrow();

      // 3. Boundary escape guard: outer <button data-relic-id="outer_relic"> wrapping relicList must NOT trigger
      const outerRelicBtn = new FakeElement('button');
      outerRelicBtn.dataset.relicId = 'outer_relic';
      outerRelicBtn.setAttribute('data-relic-id', 'outer_relic');
      const origRelicParent = relicList.parentNode;
      relicList.parentNode = outerRelicBtn;
      const relicSpacer = new FakeElement('div');
      relicList.appendChild(relicSpacer);
      onSelectRelic.mockClear();
      relicList.dispatch('click', { target: relicSpacer });
      expect(
        onSelectRelic,
        'R23-1: clicking non-button inside relicList must not escape to outer <button data-relic-id>',
      ).not.toHaveBeenCalled();
      relicList.parentNode = origRelicParent;

      // 3b. Detached / outside-boundary relic button & badge guard (parentNode === null, even with self-matching closest)
      const detachedRelicBtn = new FakeElement('button');
      detachedRelicBtn.dataset.relicId = relicBtn.dataset.relicId ?? 'detached_relic';
      detachedRelicBtn.setAttribute('data-relic-id', detachedRelicBtn.dataset.relicId);
      (detachedRelicBtn as unknown as { closest: (sel: string) => unknown }).closest = (sel) =>
        sel === 'button[data-relic-id]' ? detachedRelicBtn : null;
      onSelectRelic.mockClear();
      relicList.dispatch('click', { target: detachedRelicBtn });
      expect(
        onSelectRelic,
        'Detached <button data-relic-id> outside relicList must not trigger relic selection even with closest()',
      ).not.toHaveBeenCalled();

      const partyAffixPopover = activeDom.host.findByClass('nc-party-affix-popover')!;
      partyStrip.dispatch('mouseover', { target: partySlotBtn });
      expect(partyAffixPopover.hidden).toBe(false);
      const detachedBadge = new FakeElement('span');
      detachedBadge.className = 'nc-eot-badge';
      (detachedBadge as unknown as { closest: (sel: string) => unknown }).closest = (sel) =>
        sel === '.nc-eot-badge' ? detachedBadge : null;
      partyStrip.dispatch('mouseover', { target: detachedBadge });
      expect(
        partyAffixPopover.hidden,
        'Detached .nc-eot-badge outside partyStrip must not close partyAffixPopover even with closest()',
      ).toBe(false);

      // 3c. Pure unparented duck-typed `.closest()` & `.parentElement.closest()` badge stubs returning `{}`
      partyStrip.dispatch('mouseover', {
        target: { closest: (sel: string) => (sel === '.nc-eot-badge' ? {} : null) },
      });
      expect(
        partyAffixPopover.hidden,
        'Duck-typed { closest } returning {} for .nc-eot-badge must close partyAffixPopover',
      ).toBe(true);

      partyStrip.dispatch('mouseover', { target: partySlotBtn });
      expect(partyAffixPopover.hidden).toBe(false);
      partyStrip.dispatch('focusin', {
        target: { parentElement: { closest: (sel: string) => (sel === '.nc-switch-badge' ? {} : null) } },
      });
      expect(
        partyAffixPopover.hidden,
        'Duck-typed { parentElement: { closest } } returning {} for .nc-switch-badge must close partyAffixPopover',
      ).toBe(true);

      // 3d. Partial classList `{ contains: () => true }` on party slot must NOT false-positive as badge
      const origPartySlotClassList = partySlotBtn.classList;
      try {
        (partySlotBtn as unknown as { classList: unknown }).classList = { contains: () => true };
        partyStrip.dispatch('mouseover', { target: partySlotBtn });
        expect(
          partyAffixPopover.hidden,
          'Partial classList { contains: () => true } on party slot must fall back to className and open popover',
        ).toBe(false);
      } finally {
        (partySlotBtn as unknown as { classList: unknown }).classList = origPartySlotClassList;
      }

      // 3e. parentElement-only stub (without parentNode) inside relicList & partyStrip (isTargetContainedIn)
      const parentElOnlyText = { nodeType: 3, parentElement: relicBtn };
      onSelectRelic.mockClear();
      relicList.dispatch('click', { target: parentElOnlyText });
      expect(
        onSelectRelic,
        'parentElement-only text stub inside relicBtn must resolve inside relicList',
      ).toHaveBeenCalledTimes(1);

      partyStrip.dispatch('mouseover', { target: partySlotBtn });
      expect(partyAffixPopover.hidden).toBe(false);
      partyStrip.dispatch('mouseout', { relatedTarget: { parentElement: partySlotBtn } });
      expect(
        partyAffixPopover.hidden,
        'mouseout to parentElement-only stub inside partyStrip must stay open via isTargetContainedIn',
      ).toBe(false);

      // 3f. R24-1: detached non-badge DOM child whose closest() returns a detached badge, external throwing-parent
      //     stub, and closest() returning a non-badge DOM element inside partyStrip must ALL stay rejected!
      const detachedChildIcon = new FakeElement('i');
      (detachedChildIcon as unknown as { closest: (sel: string) => unknown }).closest = (sel) =>
        sel === '.nc-eot-badge' ? detachedBadge : null;
      partyStrip.dispatch('mouseover', { target: detachedChildIcon });
      expect(
        partyAffixPopover.hidden,
        'R24-1 Repro A: detached DOM child with closest()->detachedBadge must NOT close partyAffixPopover',
      ).toBe(false);

      const throwingParentMatch = {
        get parentElement(): never {
          throw new Error('hostile parentElement');
        },
        get parentNode(): never {
          throw new Error('hostile parentNode');
        },
      };
      const throwingParentTarget = {
        get parentElement(): never {
          throw new Error('hostile parentElement');
        },
        get parentNode(): never {
          throw new Error('hostile parentNode');
        },
        closest: (sel: string) => (sel === '.nc-eot-badge' ? throwingParentMatch : null),
      };
      partyStrip.dispatch('mouseover', { target: throwingParentTarget });
      expect(
        partyAffixPopover.hidden,
        'R24-1 Repro B: throwing parentElement/parentNode stub must NOT bypass partyStrip containment',
      ).toBe(false);

      partyStrip.dispatch('mouseover', {
        target: { closest: (sel: string) => (sel === '.nc-eot-badge' ? partySlotBtn : null) },
      });
      expect(
        partyAffixPopover.hidden,
        'R24-1 Repro C: closest(.nc-eot-badge) returning non-badge DOM element inside partyStrip must NOT close popover',
      ).toBe(false);

      // 3g. R24-4: no duplicate ancestor re-walk on detached targets & single classList read per hasElementClass check
      let detachedParentReads = 0;
      const countedDetachedBtn = new FakeElement('button');
      countedDetachedBtn.dataset.relicId = 'detached_counted';
      countedDetachedBtn.setAttribute('data-relic-id', 'detached_counted');
      Object.defineProperty(countedDetachedBtn, 'parentElement', {
        get: () => {
          detachedParentReads += 1;
          return null;
        },
        configurable: true,
      });
      Object.defineProperty(countedDetachedBtn, 'parentNode', {
        get: () => {
          detachedParentReads += 1;
          return null;
        },
        configurable: true,
      });
      onSelectRelic.mockClear();
      relicList.dispatch('click', { target: countedDetachedBtn });
      expect(onSelectRelic).not.toHaveBeenCalled();
      expect(
        detachedParentReads,
        'R24-4: naturally terminated walk on detached button must not re-walk via isTargetContainedIn (at most 2 reads: parentElement + parentNode once)',
      ).toBeLessThanOrEqual(2);

      let classListReads = 0;
      const origBadgeEl = new FakeElement('span');
      origBadgeEl.className = 'nc-eot-badge';
      partySlotBtn.appendChild(origBadgeEl);
      const savedClassList = origBadgeEl.classList;
      Object.defineProperty(origBadgeEl, 'classList', {
        get: () => {
          classListReads += 1;
          return savedClassList;
        },
        configurable: true,
      });
      partyStrip.dispatch('mouseover', { target: origBadgeEl });
      expect(partyAffixPopover.hidden).toBe(true);
      expect(
        classListReads,
        'R24-4: hasElementClass must read el.classList once (not twice via hasFullClassList + el.classList.contains)',
      ).toBe(1);
      partySlotBtn.children.pop();

      // 3h. R25-5: Text nodes (nodeType: 3) and classList-only stubs must be treated as DOM-like and require badge class
      partyStrip.dispatch('mouseover', { target: partySlotBtn });
      expect(partyAffixPopover.hidden).toBe(false);
      partyStrip.dispatch('mouseover', {
        target: { closest: (sel: string) => (sel === '.nc-eot-badge' ? { nodeType: 3, parentElement: partySlotBtn } : null) },
      });
      expect(
        partyAffixPopover.hidden,
        'R25-5: closest() returning contained Text node (nodeType: 3) must NOT bypass badge class check',
      ).toBe(false);

      partyStrip.dispatch('mouseover', {
        target: {
          closest: (sel: string) =>
            sel === '.nc-eot-badge'
              ? { parentElement: partySlotBtn, classList: { contains: () => false, add: () => {}, remove: () => {} } }
              : null,
        },
      });
      expect(
        partyAffixPopover.hidden,
        'R25-5: closest() returning contained classList-only non-badge stub must NOT close popover',
      ).toBe(false);

      partyStrip.dispatch('mouseover', {
        target: {
          closest: (sel: string) =>
            sel === '.nc-eot-badge'
              ? { classList: { contains: () => false, add: () => {}, remove: () => {} } }
              : null,
        },
      });
      expect(
        partyAffixPopover.hidden,
        'R25-5: closest() returning detached classList-only stub must NOT close popover',
      ).toBe(false);

      // 3i. R25-6: hasCssClassToken must NOT treat non-whitespace ASCII control chars (\x00, \x0b, \x1f) as delimiters
      const ctrlClassEl = new FakeElement('span');
      (ctrlClassEl as unknown as { classList: unknown }).classList = undefined;
      partySlotBtn.appendChild(ctrlClassEl);
      for (const badClassName of ['foo\x00nc-eot-badge', 'foo\x0bnc-eot-badge', 'foo\x1fnc-eot-badge']) {
        ctrlClassEl.className = badClassName;
        partyStrip.dispatch('mouseover', { target: ctrlClassEl });
        expect(
          partyAffixPopover.hidden,
          `R25-6: control-char separated className ${JSON.stringify(badClassName)} must NOT match nc-eot-badge`,
        ).toBe(false);
      }
      ctrlClassEl.className = 'foo\tnc-eot-badge\n';
      partyStrip.dispatch('mouseover', { target: ctrlClassEl });
      expect(
        partyAffixPopover.hidden,
        'R25-6: genuine ASCII whitespace (\\t, \\n) delimited className MUST match nc-eot-badge',
      ).toBe(true);
      partySlotBtn.children.pop();

      // 3j. R26-3: non-DOM objects carrying parentElement/parentNode into partyStrip MUST NOT bypass badge class check
      partyStrip.dispatch('mouseover', { target: partySlotBtn });
      expect(partyAffixPopover.hidden).toBe(false);
      partyStrip.dispatch('mouseover', {
        target: {
          closest: (sel: string) =>
            sel === '.nc-eot-badge' ? { parentElement: partySlotBtn } : null,
        },
      });
      expect(
        partyAffixPopover.hidden,
        'R26-3: closest() returning contained { parentElement } object without badge class must NOT close popover',
      ).toBe(false);
      partyStrip.dispatch('mouseover', {
        target: {
          closest: (sel: string) =>
            sel === '.nc-switch-badge' ? { parentNode: partySlotBtn } : null,
        },
      });
      expect(
        partyAffixPopover.hidden,
        'R26-3: closest() returning contained { parentNode } object without badge class must NOT close popover',
      ).toBe(false);

      // 3k. R26-4: setElementClass without classList must split ONLY on HTML ASCII whitespace (not \x0b / \u00a0)
      const hudRoot = activeDom.host.findByClass('nc-hud')!;
      const mixerToggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const savedRootClassList = hudRoot.classList;
      const savedRootClassName = hudRoot.className;
      try {
        (hudRoot as unknown as { classList: unknown }).classList = undefined;
        for (const nonAsciiWs of ['\x0b', '\u00a0']) {
          const gluedToken = `nc-hud${nonAsciiWs}nc-hud--mixer-open`;
          hudRoot.className = gluedToken;
          // Open mixer -> must ADD real space-delimited 'nc-hud--mixer-open' instead of early-returning
          mixerToggleBtn.dispatch('click');
          expect(
            hudRoot.className.split(/[ \t\n\f\r]+/).includes('nc-hud--mixer-open'),
            `R26-4: opening mixer on ${JSON.stringify(gluedToken)} must add genuine ASCII-delimited nc-hud--mixer-open`,
          ).toBe(true);
          // Close mixer -> must remove ONLY the genuine token and preserve gluedToken intact
          mixerToggleBtn.dispatch('click');
          expect(
            hudRoot.className,
            `R26-4: closing mixer must preserve non-ASCII-whitespace glued token ${JSON.stringify(gluedToken)}`,
          ).toBe(gluedToken);
        }
      } finally {
        (hudRoot as unknown as { classList: unknown }).classList = savedRootClassList;
        hudRoot.className = savedRootClassName;
      }

      // 4. R23-5: cycleSkillInspect() after destroy() must return null WITHOUT calling closeSkillPopover / mutating DOM
      hud.destroy();
      let postDestroyAttrWrites = 0;
      const origSetAttr = skillInspectBtn.setAttribute.bind(skillInspectBtn);
      skillInspectBtn.setAttribute = (name: string, val: string) => {
        postDestroyAttrWrites += 1;
        origSetAttr(name, val);
      };
      expect(hud.cycleSkillInspect?.()).toBeNull();
      expect(
        postDestroyAttrWrites,
        'R23-5: cycleSkillInspect() after destroy() must not call closeSkillPopover() or mutate skillInspectBtn',
      ).toBe(0);
    } finally {
      (globalThis as unknown as { Element: unknown }).Element = origEl;
      (globalThis as unknown as { HTMLElement: unknown }).HTMLElement = origHtml;
      (globalThis as unknown as { HTMLButtonElement: unknown }).HTMLButtonElement = origBtn;
      (globalThis as unknown as { Node: unknown }).Node = origNode;
      hud.destroy();
    }
  });

  it('[R27-4 & R27-6] guards M5 target/pact handlers when global Node is absent & after destroy(), and enforces mutual exclusion between audio mixer and HUD popovers/battle log', () => {
    activeDom = installFakeDom();
    const origNode = (globalThis as unknown as { Node?: unknown }).Node;
    (globalThis as unknown as { Node?: unknown }).Node = undefined;
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(battleSnap, { isPreview: false });

      const targetInspectBtn = activeDom.host.findByClass('nc-target-inspect-btn')!;
      const targetPopover = activeDom.host.findByClass('nc-target-popover')!;
      const battleLogBtn = activeDom.host.findByClass('nc-battle-log-btn')!;
      const battleLogDrawer = activeDom.host.findByClass('nc-battle-log-drawer')!;
      const pactPopover = activeDom.host.findByClass('nc-pact-popover')!;
      const pactSlot = activeDom.host.findByClass('nc-pact-slot')!;
      const mixerToggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const partyAffixPopover = activeDom.host.findByClass('nc-party-affix-popover')!;

      // R27-4a: mouseout / focusout on targetInspectBtn & pactSlot with global Node === undefined MUST NOT throw ReferenceError
      expect(() => {
        targetInspectBtn.dispatch('mouseover');
        targetInspectBtn.dispatch('mouseout', { relatedTarget: targetPopover });
        targetInspectBtn.dispatch('focusin');
        targetInspectBtn.dispatch('focusout', { relatedTarget: targetPopover });
        pactSlot.dispatch('mouseover');
        pactSlot.dispatch('mouseout', { relatedTarget: pactPopover });
        pactSlot.dispatch('focusin');
        pactSlot.dispatch('focusout', { relatedTarget: pactPopover });
      }).not.toThrow();
      expect(pactPopover.hidden).toBe(false);

      // R27-6a: opening mixer via button click (keyboard Enter/Space path bypassing document pointerdown) closes open battleLogDrawer / targetPopover / pactPopover
      battleLogBtn.dispatch('click');
      expect(battleLogDrawer.hidden).toBe(false);
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      expect(
        battleLogDrawer.hidden,
        'R27-6a: opening mixer must close already-open battleLogDrawer',
      ).toBe(true);

      // R27-6b: while mixerOpen === true, background hover on targetInspectBtn / pactSlot / partyStrip MUST NOT pop tooltips behind mixer
      targetInspectBtn.dispatch('mouseover');
      expect(
        targetPopover.hidden,
        'R27-6b: targetPopover must NOT open on hover while audio mixer is open',
      ).toBe(true);
      pactSlot.dispatch('mouseover');
      expect(
        pactPopover.hidden,
        'R27-6b: pactPopover must NOT open on hover while audio mixer is open',
      ).toBe(true);
      const firstSlotBtn = partyStrip.findAll((el) => el.dataset.slotIndex === '0')[0]!;
      partyStrip.dispatch('mouseover', { target: firstSlotBtn });
      expect(
        partyAffixPopover.hidden,
        'R27-6b: partyAffixPopover must NOT open on hover while audio mixer is open',
      ).toBe(true);

      // R27-6c: explicit click on battleLogBtn while mixer is open closes mixer cleanly and opens battleLogDrawer
      battleLogBtn.dispatch('click');
      expect(
        mixerPopover.hidden,
        'R27-6c: explicit click on battleLogBtn must close audio mixer',
      ).toBe(true);
      expect(battleLogDrawer.hidden).toBe(false);

      // R27-4b: after hud.destroy(), late events on battleLogBtn / targetInspectBtn / pactSlot MUST be pure no-ops
      hud.destroy();
      expect(battleLogDrawer.hidden).toBe(true);
      expect(targetPopover.hidden).toBe(true);
      expect(pactPopover.hidden).toBe(true);
      battleLogBtn.dispatch('click');
      targetInspectBtn.dispatch('click');
      targetInspectBtn.dispatch('mouseover');
      pactSlot.dispatch('mouseover');
      expect(
        battleLogDrawer.hidden && targetPopover.hidden && pactPopover.hidden,
        'R27-4b: M5 handlers must ignore late events after hud.destroy()',
      ).toBe(true);
    } finally {
      (globalThis as unknown as { Node?: unknown }).Node = origNode;
      hud.destroy();
    }
  });

  it('R28-4 (P1): clicking saveBtn while mixer is open closes mixer without stealing focus ui-click sound, and keyboard-activating saveBtn also closes mixer', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn();
    const onManualSave = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound,
      onManualSave,
    });
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const mixerToggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const saveBtn = activeDom.host.findByClass('nc-save-pill')!;
      expect(saveBtn).toBeDefined();

      // 1. Pointer click path: open mixer -> mousedown(saveBtn) -> click(saveBtn)
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      onUiSound.mockClear();
      onManualSave.mockClear();

      activeDom.dispatchDocumentPointerDown(saveBtn);
      expect(mixerPopover.hidden).toBe(true);
      expect(
        onUiSound,
        'R28-4: mousedown on saveBtn must NOT fire onUiSound("focus") that would throttle save confirm chime',
      ).not.toHaveBeenCalled();

      saveBtn.dispatch('click');
      expect(onManualSave).toHaveBeenCalledTimes(1);

      // 2. Keyboard activation path: open mixer -> direct click(saveBtn) without mousedown must also close mixer
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      onManualSave.mockClear();

      saveBtn.dispatch('click');
      expect(
        mixerPopover.hidden,
        'R28-4: keyboard click on saveBtn must close open audio mixer popover',
      ).toBe(true);
      expect(onManualSave).toHaveBeenCalledTimes(1);
    } finally {
      hud.destroy();
    }
  });

  it('R29-1 / R29-2 / R29-4 (P1/P2): blocks onPartyContextMenu while mixerOpen, guards bare .blur() on topbar/skill buttons via blurSafe, and prevents double focus sound on targetInspectBtn/skillInspectBtn mousedown', () => {
    activeDom = installFakeDom();
    const onUiSound = vi.fn();
    const onManualSave = vi.fn();
    const onOpenCodex = vi.fn();
    const onToggleMotionMode = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound,
      onManualSave,
      onOpenCodex,
      onToggleMotionMode,
    });
    try {
      const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(battleSnap, { isPreview: false });

      const mixerToggleBtn = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const partyAffixPopover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const firstSlotBtn = partyStrip.findAll((el) => el.dataset.slotIndex === '0')[0]!;
      const saveBtn = activeDom.host.findByClass('nc-save-pill')!;
      const codexBtn = activeDom.host.findByClass('nc-codex-btn')!;
      const motionBtn = activeDom.host.findByClass('nc-motion-btn')!;
      const targetInspectBtn = activeDom.host.findByClass('nc-target-inspect-btn')!;
      const skillInspectBtn = activeDom.host.findByClass('nc-skill-inspect-btn')!;

      // R29-1: opening mixer then dispatching contextmenu on a party slot (e.g. Shift+F10 / ContextMenu key
      // without preceding document mousedown) MUST NOT open partyAffixPopover behind the open mixer.
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      partyStrip.dispatch('contextmenu', { target: firstSlotBtn });
      expect(
        partyAffixPopover.hidden,
        'R29-1: onPartyContextMenu must NOT open partyAffixPopover while audio mixer is open',
      ).toBe(true);
      expect(mixerPopover.hidden).toBe(false);

      // R29-4: clicking targetInspectBtn or skillInspectBtn while mixer is open MUST close mixer silently
      // on mousedown (0 focus sound from mousedown) so the subsequent click emits only a single focus sound.
      onUiSound.mockClear();
      activeDom.dispatchDocumentPointerDown(targetInspectBtn);
      expect(mixerPopover.hidden).toBe(true);
      expect(
        onUiSound,
        'R29-4: mousedown on targetInspectBtn while mixerOpen must NOT emit extra focus ui-click',
      ).not.toHaveBeenCalled();

      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      onUiSound.mockClear();
      activeDom.dispatchDocumentPointerDown(skillInspectBtn);
      expect(mixerPopover.hidden).toBe(true);
      expect(
        onUiSound,
        'R29-4: mousedown on skillInspectBtn while mixerOpen must NOT emit extra focus ui-click',
      ).not.toHaveBeenCalled();

      // R29-2: throwing/missing .blur() on saveBtn, codexBtn, skillInspectBtn, motionBtn must NOT throw or block handlers/mixer close
      for (const btn of [saveBtn, codexBtn, skillInspectBtn, motionBtn]) {
        (btn as unknown as { blur: () => void }).blur = () => {
          throw new Error('hostile blur');
        };
      }
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      onManualSave.mockClear();
      expect(() => saveBtn.dispatch('click')).not.toThrow();
      expect(mixerPopover.hidden).toBe(true);
      expect(onManualSave).toHaveBeenCalledTimes(1);

      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      onOpenCodex.mockClear();
      expect(() => codexBtn.dispatch('click')).not.toThrow();
      expect(mixerPopover.hidden).toBe(true);
      expect(onOpenCodex).toHaveBeenCalledTimes(1);

      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      expect(() => skillInspectBtn.dispatch('click')).not.toThrow();
      expect(mixerPopover.hidden).toBe(true);

      onToggleMotionMode.mockClear();
      expect(() => motionBtn.dispatch('click')).not.toThrow();
      expect(onToggleMotionMode).toHaveBeenCalledTimes(1);
    } finally {
      hud.destroy();
    }
  });
});
