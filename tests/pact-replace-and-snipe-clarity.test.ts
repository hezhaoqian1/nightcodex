import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  resolveBackRowSnipeTargetIndex,
  resolveRecommendedPactReplaceSlot,
  shouldIdleRedrawStage,
  shouldOpenPactReplaceModal,
  shouldPreventStageKeyDefault,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub with Real Listener & Focus Tracking
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class StubNode {
  public parentNode: StubNode | null = null;
  public isConnected = true;
}

class StubElement extends StubNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  private _textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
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
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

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
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild(child: StubElement): StubElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof StubElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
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

  public click(): void {
    if (this.disabled) {
      return;
    }
    let cur: StubNode | null = this;
    while (cur instanceof StubElement) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          entry.listener({ target: this });
        }
      }
      cur = cur.parentNode;
    }
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) {
      doc.activeElement = this;
    }
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) {
      doc.activeElement = null;
    }
  }

  public getContext(): null {
    return null;
  }

  public closest(selector: string): StubElement | null {
    let cur: StubNode | null = this;
    while (cur instanceof StubElement) {
      if (
        selector === 'button[data-slot-index]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.slotIndex !== undefined
      ) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public findAll(predicate: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const visit = (node: StubElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): StubElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

class StubButtonElement extends StubElement {
  constructor() {
    super('button');
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface DomHarness {
  readonly host: StubElement;
  readonly doc: { activeElement: unknown };
  readonly windowListeners: WindowListenerEntry[];
  dispatchKeyDown(init: {
    code: string;
    key?: string;
    repeat?: boolean;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: unknown;
  }): { readonly defaultPrevented: boolean; readonly propagationStopped: boolean };
  restore(): void;
}

function installDomHarness(): DomHarness {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new StubElement('div');
  const windowListeners: WindowListenerEntry[] = [];
  const doc = {
    body: host,
    activeElement: null as unknown,
    createElement(tag: string): StubElement {
      return tag.toLowerCase() === 'button' ? new StubButtonElement() : new StubElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  const win = {
    devicePixelRatio: 1,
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

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: StubNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: StubButtonElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    doc,
    windowListeners,
    dispatchKeyDown(init) {
      let defaultPrevented = false;
      let propagationStopped = false;
      const ev = {
        code: init.code,
        key: init.key ?? init.code,
        repeat: init.repeat ?? false,
        shiftKey: init.shiftKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        altKey: init.altKey ?? false,
        target: init.target ?? doc.activeElement ?? host,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented, propagationStopped };
    },
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

let activeHarness: DomHarness | null = null;
afterEach(() => {
  activeHarness?.restore();
  activeHarness = null;
});

// =============================================================================
// Battle Fixture Helpers (Real src/sim + CONTENT_PACK)
// =============================================================================

function enterFirstBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[],
  content: ContentPack = CONTENT_PACK,
): RunState {
  let state = createRun(seed, { starterParty, content, rollStarterAffixes: true });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected at least one unresolved encounter on floor 1');
  }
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
    for (const [dx, dy] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ] as const) {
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
    state = step(state, { type: 'move', dir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeMockUnitView(overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string }): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 40,
    maxHp: overrides.maxHp ?? 60,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [
      { id: 'aff_agile', name: '疾行', summary: '速度提升', polarity: 'positive' },
    ],
  };
}

function buildSamplePactRequest(overrides?: Partial<PactReplaceRequest>): PactReplaceRequest {
  const slots: readonly PactReplaceSlotOption[] = [
    {
      slotIndex: 0,
      unit: makeMockUnitView({
        speciesId: 'echo_eave',
        name: '檐铃枭',
        clan: 'echo',
        element: 'water',
        isActive: true,
        hp: 48,
        maxHp: 56,
      }),
      isLivingActive: true,
      isRecommended: false,
    },
    {
      slotIndex: 1,
      unit: makeMockUnitView({
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        row: 'back',
        hp: 45,
        maxHp: 60,
        affixes: [{ id: 'aff_thorns', name: '棘皮', summary: '受击反伤', polarity: 'tradeoff' }],
      }),
      isLivingActive: false,
      isRecommended: false,
    },
    {
      slotIndex: 2,
      unit: makeMockUnitView({
        speciesId: 'ember_candle',
        name: '残烛灵',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        hp: 18,
        maxHp: 60,
        affixes: [],
      }),
      isLivingActive: false,
      isRecommended: true,
    },
  ];
  return {
    targetIndex: 0,
    targetName: '碑印兽',
    targetSpeciesId: 'seal_stele',
    targetClan: 'seal',
    targetElement: 'earth',
    chancePct: 78,
    slots,
    recommendedSlotIndex: 2,
    ...overrides,
  };
}

// =============================================================================
// Feature 1: Full-Party 3/3 Pact Replacement Slot Picker
// =============================================================================

describe('Feature 1: Full-Party (3/3) Pact Replacement Slot Picker', () => {
  it('triggers picker ONLY when live battle, 3/3 full party, conditionMet, attempts left, living active & living foe', () => {
    const base = {
      isPreview: false,
      phase: 'battle' as const,
      partySize: 3,
      partyMaxSize: 3,
      hasLivingActiveMember: true,
      hasLivingEnemy: true,
      pactConditionMet: true,
      pactAttempts: 0,
      maxPactAttempts: 3,
    };

    expect(shouldOpenPactReplaceModal(base)).toBe(true);
    // Party not full (< 3): zero extra clicks!
    expect(shouldOpenPactReplaceModal({ ...base, partySize: 1 })).toBe(false);
    expect(shouldOpenPactReplaceModal({ ...base, partySize: 2 })).toBe(false);
    // Condition unmet or attempts exhausted: dispatch directly so sim/whisper reports reason
    expect(shouldOpenPactReplaceModal({ ...base, pactConditionMet: false })).toBe(false);
    expect(shouldOpenPactReplaceModal({ ...base, pactAttempts: 3, maxPactAttempts: 3 })).toBe(false);
    // Preview mode or non-battle phase
    expect(shouldOpenPactReplaceModal({ ...base, isPreview: true })).toBe(false);
    expect(shouldOpenPactReplaceModal({ ...base, phase: 'explore' })).toBe(false);
    expect(shouldOpenPactReplaceModal({ ...base, hasLivingEnemy: false })).toBe(false);
    expect(shouldOpenPactReplaceModal({ ...base, hasLivingActiveMember: false })).toBe(false);
  });

  it('computes recommended replacement slot matching sim priority (first fainted -> weakest rarity/HP-ratio bench)', () => {
    const rarityMap = new Map(CONTENT_PACK.species.map((s) => [s.id, s.rarity]));

    // 1. First fainted slot always wins (even if slot 1 has higher HP ratio elsewhere)
    expect(
      resolveRecommendedPactReplaceSlot(
        [
          { speciesId: 'echo_eave', hp: 50, maxHp: 60 },
          { speciesId: 'corrode_moss', hp: 0, maxHp: 60 },
          { speciesId: 'ember_candle', hp: 10, maxHp: 60 },
        ],
        0,
        rarityMap,
      ),
    ).toBe(1);

    // 2. All alive: never recommends living active (idx 0); prefers lower HP ratio among same-rarity bench
    expect(
      resolveRecommendedPactReplaceSlot(
        [
          { speciesId: 'echo_eave', hp: 5, maxHp: 60 }, // living active -> forbidden
          { speciesId: 'corrode_moss', hp: 48, maxHp: 60 }, // 80%
          { speciesId: 'ember_candle', hp: 18, maxHp: 60 }, // 30%
        ],
        0,
        rarityMap,
      ),
    ).toBe(2);

    // 3. All alive, bench slot 1 lower HP ratio than slot 2
    expect(
      resolveRecommendedPactReplaceSlot(
        [
          { speciesId: 'echo_eave', hp: 55, maxHp: 60 },
          { speciesId: 'corrode_moss', hp: 15, maxHp: 60 }, // 25%
          { speciesId: 'ember_candle', hp: 50, maxHp: 60 }, // 83%
        ],
        0,
        rarityMap,
      ),
    ).toBe(1);
  });

  it('renders dialog semantics, disables living active slot, handles [1]/[2]/[3]/[Enter]/[P]/[Esc], and never replaces active', () => {
    activeHarness = installDomHarness();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();

    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });

    expect(modal.isOpen()).toBe(false);
    const request = buildSamplePactRequest();
    modal.open(request);
    expect(modal.isOpen()).toBe(true);

    const card = activeHarness.host.findByClass('nc-pact-replace-card');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('role')).toBe('dialog');
    expect(card?.getAttribute('aria-modal')).toBe('true');

    const title = activeHarness.host.findByClass('nc-pact-replace-title');
    expect(title?.textContent).toBe('满编结契 · 选择替换位（目标：「碑印兽」 78%）');

    const slotButtons = activeHarness.host.findAll((el) =>
      el.classList.contains('nc-pact-replace-slot'),
    );
    expect(slotButtons).toHaveLength(3);
    // Slot 0: living active -> disabled with locked tag
    expect(slotButtons[0]!.disabled).toBe(true);
    expect(slotButtons[0]!.textContent).toContain('当前主战（不可替换）');
    // Slot 1: selectable bench with affix
    expect(slotButtons[1]!.disabled).toBe(false);
    expect(slotButtons[1]!.textContent).toContain('苔蚀兽');
    expect(slotButtons[1]!.textContent).toContain('棘皮');
    // Slot 2: recommended replacement badge & initially focused
    expect(slotButtons[2]!.disabled).toBe(false);
    expect(slotButtons[2]!.textContent).toContain('推荐替换');
    expect(activeHarness.doc.activeElement).toBe(slotButtons[2]);

    // Pressing [1] on disabled living active slot must NOT select or close
    const key1 = activeHarness.dispatchKeyDown({ code: 'Digit1', key: '1' });
    expect(key1.defaultPrevented).toBe(true);
    expect(onSelectSlot).not.toHaveBeenCalled();
    expect(modal.isOpen()).toBe(true);

    // Pressing [2] immediately picks slot index 1 and closes modal
    const key2 = activeHarness.dispatchKeyDown({ code: 'Digit2', key: '2' });
    expect(key2.defaultPrevented).toBe(true);
    expect(onSelectSlot).toHaveBeenCalledTimes(1);
    expect(onSelectSlot).toHaveBeenCalledWith(0, 1);
    expect(modal.isOpen()).toBe(false);

    // Reopen and press [3] -> picks slot index 2
    modal.open(request);
    activeHarness.dispatchKeyDown({ code: 'Digit3', key: '3' });
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, 2);
    expect(modal.isOpen()).toBe(false);

    // Reopen and press [P] a second time -> confirms recommended slot (index 2) in 1 keystroke
    modal.open(request);
    activeHarness.dispatchKeyDown({ code: 'KeyP', key: 'p' });
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, 2);
    expect(modal.isOpen()).toBe(false);

    // Reopen and press [Enter] -> confirms focused recommended slot (index 2)
    modal.open(request);
    activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, 2);
    expect(modal.isOpen()).toBe(false);

    // Reopen, focus slot 1, press [Enter] -> confirms focused slot 1 (not blindly recommended slot 2!)
    modal.open(request);
    const freshSlots = activeHarness.host.findAll((el) =>
      el.classList.contains('nc-pact-replace-slot'),
    );
    freshSlots[1]!.focus();
    activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);
    expect(modal.isOpen()).toBe(false);

    // Reopen, focus Cancel button, press [Enter] -> cancels instead of confirming a slot
    modal.open(request);
    const cancelBtn = activeHarness.host.findByClass('nc-pact-replace-cancel');
    expect(cancelBtn).not.toBeNull();
    cancelBtn!.focus();
    activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSelectSlot).toHaveBeenCalledTimes(5);
    expect(modal.isOpen()).toBe(false);

    // Reopen and press [Escape] -> cancels cleanly without selecting a slot
    modal.open(request);
    const esc = activeHarness.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
    expect(esc.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(modal.isOpen()).toBe(false);

    modal.destroy();
  });

  it('preserves native Spacebar button activation, pauses stage redraws, and cleans up all listeners on destroy()', () => {
    activeHarness = installDomHarness();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();

    expect(activeHarness.windowListeners).toHaveLength(0);
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    expect(activeHarness.windowListeners).toHaveLength(1);

    // Idle stage redraw must pause while Pact Replace modal is open
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: true,
        codexOpen: false,
        settlementOpen: false,
        pactReplaceOpen: true,
        reducedMotion: false,
        frameAccumSec: 1,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);

    // Space on focused dialog button MUST NOT preventDefault (preserves native click activation)
    expect(
      shouldPreventStageKeyDefault('Space', {
        codexOpen: false,
        settlementOpen: false,
        pactReplaceOpen: true,
        isInteractiveTarget: true,
      }),
    ).toBe(false);
    expect(
      shouldPreventStageKeyDefault('Space', {
        codexOpen: false,
        settlementOpen: false,
        pactReplaceOpen: true,
        isInteractiveTarget: false,
      }),
    ).toBe(true);

    modal.open(buildSamplePactRequest());
    const slotButtons = activeHarness.host.findAll((el) =>
      el.classList.contains('nc-pact-replace-slot'),
    );
    const cancelBtn = activeHarness.host.findByClass('nc-pact-replace-cancel')!;

    // Spacebar on focused selectable slot button does NOT preventDefault
    slotButtons[1]!.focus();
    const spaceOnBtn = activeHarness.dispatchKeyDown({ code: 'Space', key: ' ' });
    expect(spaceOnBtn.defaultPrevented).toBe(false);
    // Simulate browser native Spacebar click on focused button -> selects slot 1
    slotButtons[1]!.click();
    expect(onSelectSlot).toHaveBeenCalledWith(0, 1);
    expect(modal.isOpen()).toBe(false);

    // Spacebar on focused Cancel button does NOT preventDefault; click cancels
    modal.open(buildSamplePactRequest());
    cancelBtn.focus();
    const spaceOnCancel = activeHarness.dispatchKeyDown({ code: 'Space', key: ' ' });
    expect(spaceOnCancel.defaultPrevented).toBe(false);
    cancelBtn.click();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Spacebar on non-interactive backdrop prevents page scroll
    modal.open(buildSamplePactRequest());
    activeHarness.doc.activeElement = activeHarness.host;
    const spaceOnBackdrop = activeHarness.dispatchKeyDown({
      code: 'Space',
      key: ' ',
      target: activeHarness.host,
    });
    expect(spaceOnBackdrop.defaultPrevented).toBe(true);

    // destroy() removes DOM and detaches all window listeners cleanly (idempotent)
    modal.destroy();
    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeHarness.windowListeners).toHaveLength(0);
    expect(activeHarness.host.children).toHaveLength(0);

    // Keys after destroy do nothing
    activeHarness.dispatchKeyDown({ code: 'Digit2', key: '2' });
    activeHarness.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
    expect(onSelectSlot).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('dispatches exact chosen replaceSlotIndex to real src/sim step() and verifies the chosen bench slot is replaced', () => {
    activeHarness = installDomHarness();

    // Use real CONTENT_PACK with high basePactBp on enemy species so pact succeeds deterministically
    // without touching src/sim/**.
    const guaranteedPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) => ({
        ...sp,
        basePactBp: 9500,
        bondCondition: undefined,
      })),
    };

    const baseBattle = enterFirstBattle(
      20261128,
      [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      guaranteedPack,
    );

    // Make the enemy a distinct species with weakness so chanceBp hits max (95%) and succeeds on seed
    const origEnemy = baseBattle.battle!.enemies[0]!;
    const enemySpeciesId = 'seal_stele';
    const readyEnemy: CreatureInstance = {
      ...origEnemy,
      speciesId: enemySpeciesId,
      clan: 'seal',
      element: 'earth',
      hp: 1,
      maxHp: 80,
      shield: 0,
      weakness: 5,
      hostility: 0,
    };
    const readyState: RunState = {
      ...baseBattle,
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: baseBattle.party.members.map((m, idx) =>
          idx === 2 ? { ...m, hp: Math.max(1, Math.floor(m.maxHp * 0.25)) } : m,
        ),
      },
      battle: {
        ...baseBattle.battle!,
        enemies: [readyEnemy],
        pactTargetUid: readyEnemy.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors,
          chanceBp: 9500,
          conditionMet: true,
        },
      },
    };

    const vm = projectRunStateToViewModel(readyState, { content: guaranteedPack });
    const rarityMap = new Map(guaranteedPack.species.map((s) => [s.id, s.rarity]));
    const recommendedIdx = resolveRecommendedPactReplaceSlot(
      readyState.party.members,
      readyState.party.activeIndex,
      rarityMap,
    );
    expect(recommendedIdx).toBe(2); // slot 2 has lowest HP ratio (25%)

    const makeRequest = (): PactReplaceRequest => ({
      targetIndex: 0,
      targetName: vm.battle!.binding!.targetName,
      chancePct: vm.battle!.binding!.chancePct,
      recommendedSlotIndex: recommendedIdx,
      slots: vm.party.map((unit, idx) => ({
        slotIndex: idx,
        unit,
        isLivingActive: idx === readyState.party.activeIndex && unit.hp > 0,
        isRecommended: idx === recommendedIdx,
      })),
    });

    // Case A: Player overrides recommendation by pressing [2] (slot index 1: corrode_moss)
    let afterChooseSlot1: RunState | null = null;
    const modalA = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: (targetIndex, replaceSlotIndex) => {
        afterChooseSlot1 = step(
          readyState,
          { type: 'attempt_pact', targetIndex, replaceSlotIndex },
          guaranteedPack,
        );
      },
    });
    modalA.open(makeRequest());
    activeHarness.dispatchKeyDown({ code: 'Digit2', key: '2' });
    modalA.destroy();

    expect(afterChooseSlot1).not.toBeNull();
    expect(
      afterChooseSlot1!.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded),
    ).toBe(true);
    expect(afterChooseSlot1!.party.members).toHaveLength(3);
    expect(afterChooseSlot1!.party.members[0]!.speciesId).toBe('echo_eave'); // living active untouched
    expect(afterChooseSlot1!.party.members[1]!.speciesId).toBe(enemySpeciesId); // chosen slot 1 replaced!
    expect(afterChooseSlot1!.party.members[2]!.speciesId).toBe('ember_candle'); // slot 2 preserved!

    // Case B: Player confirms recommended slot (slot index 2: ember_candle) via [Enter]
    let afterChooseSlot2: RunState | null = null;
    const modalB = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: (targetIndex, replaceSlotIndex) => {
        afterChooseSlot2 = step(
          readyState,
          { type: 'attempt_pact', targetIndex, replaceSlotIndex },
          guaranteedPack,
        );
      },
    });
    modalB.open(makeRequest());
    activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
    modalB.destroy();

    expect(afterChooseSlot2).not.toBeNull();
    expect(
      afterChooseSlot2!.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded),
    ).toBe(true);
    expect(afterChooseSlot2!.party.members[0]!.speciesId).toBe('echo_eave');
    expect(afterChooseSlot2!.party.members[1]!.speciesId).toBe('corrode_moss'); // slot 1 preserved!
    expect(afterChooseSlot2!.party.members[2]!.speciesId).toBe(enemySpeciesId); // chosen slot 2 replaced!
  });
});

// =============================================================================
// Feature 2: Back-Row Snipe (`rowTarget === 'back'`) Target Clarity Indicator
// =============================================================================

describe('Feature 2: Back-Row Snipe Target Clarity Indicator', () => {
  it('returns back enemy index ONLY when !hasManualTargetSelection, enemies >= 2, back alive, and primary [J] skill targets back row', () => {
    const duoAlive = [
      { hp: 80, row: 'front' as const },
      { hp: 65, row: 'back' as const },
    ];

    // Core case: auto-snipe active!
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: duoAlive,
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
        selectedTargetIndex: 0,
      }),
    ).toBe(1);

    // Also works when selectedTargetIndex is omitted
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: duoAlive,
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
      }),
    ).toBe(1);

    // Manual target selection ([Tab] or click) immediately hides secondary auto-snipe indicator
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: duoAlive,
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: true,
        selectedTargetIndex: 0,
      }),
    ).toBeNull();
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: duoAlive,
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: true,
        selectedTargetIndex: 1,
      }),
    ).toBeNull();

    // Front-row or neutral primary [J] skill -> null
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: duoAlive,
        primarySkillRowTarget: 'front',
        hasManualTargetSelection: false,
        selectedTargetIndex: 0,
      }),
    ).toBeNull();
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: duoAlive,
        primarySkillRowTarget: undefined,
        hasManualTargetSelection: false,
        selectedTargetIndex: 0,
      }),
    ).toBeNull();

    // Solo enemy -> null
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: [{ hp: 80, row: 'front' }],
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
        selectedTargetIndex: 0,
      }),
    ).toBeNull();

    // Back enemy fainted -> null
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: [
          { hp: 80, row: 'front' },
          { hp: 0, row: 'back' },
        ],
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
        selectedTargetIndex: 0,
      }),
    ).toBeNull();

    // Front enemy fainted (only 1 living enemy left) -> null
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: [
          { hp: 0, row: 'front' },
          { hp: 65, row: 'back' },
        ],
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
      }),
    ).toBeNull();

    // Selected target is already the back enemy -> null (never double-draw gold + jade reticles)
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: duoAlive,
        primarySkillRowTarget: 'back',
        hasManualTargetSelection: false,
        selectedTargetIndex: 1,
      }),
    ).toBeNull();
  });

  it('activates cleanly for real echo_eave (檐铃惊夜·后) in duo battles and stays null for front-row corrode_moss', () => {
    const baseEcho = enterFirstBattle(20261128, [{ speciesId: 'echo_eave' }]);
    const templateEnemy = baseEcho.battle!.enemies[0]!;
    const duoBattle: RunState = {
      ...baseEcho,
      battle: {
        ...baseEcho.battle!,
        enemies: [
          { ...templateEnemy, uid: 'foe_front', row: 'front', hp: 70, maxHp: 70 },
          { ...templateEnemy, uid: 'foe_back', speciesId: 'seal_ink', row: 'back', hp: 60, maxHp: 60 },
        ],
      },
    };
    const echoVm = projectRunStateToViewModel(duoBattle, { content: CONTENT_PACK });
    expect(echoVm.battle?.activeSkills?.[0]?.rowTarget).toBe('back');
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: echoVm.battle!.foes,
        primarySkillRowTarget: echoVm.battle?.activeSkills?.[0]?.rowTarget,
        hasManualTargetSelection: false,
        selectedTargetIndex: 0,
      }),
    ).toBe(1);

    // Front-row starter corrode_moss does not trigger back-row snipe indicator
    const baseMoss = enterFirstBattle(20261128, [{ speciesId: 'corrode_moss' }]);
    const mossDuo: RunState = {
      ...baseMoss,
      battle: {
        ...baseMoss.battle!,
        enemies: [
          { ...templateEnemy, uid: 'foe_front', row: 'front', hp: 70, maxHp: 70 },
          { ...templateEnemy, uid: 'foe_back', speciesId: 'seal_ink', row: 'back', hp: 60, maxHp: 60 },
        ],
      },
    };
    const mossVm = projectRunStateToViewModel(mossDuo, { content: CONTENT_PACK });
    expect(mossVm.battle?.activeSkills?.[0]?.rowTarget).not.toBe('back');
    expect(
      resolveBackRowSnipeTargetIndex({
        enemies: mossVm.battle!.foes,
        primarySkillRowTarget: mossVm.battle?.activeSkills?.[0]?.rowTarget,
        hasManualTargetSelection: false,
        selectedTargetIndex: 0,
      }),
    ).toBeNull();
  });

  it('wires both features cleanly in ExploreScene.ts with zero deep sim imports or forbidden terms in pactReplaceModal.ts', () => {
    const sceneSrc = fs.readFileSync(path.resolve('src/scenes/ExploreScene.ts'), 'utf8');
    expect(sceneSrc).toContain('mountPactReplaceModal');
    expect(sceneSrc).toContain('shouldOpenPactReplaceModal');
    expect(sceneSrc).toContain('resolveBackRowSnipeTargetIndex');
    expect(sceneSrc).toContain('drawBackSnipeIndicator');
    expect(sceneSrc).toContain('[J] 越排满伤');
    expect(sceneSrc).toContain('pactReplaceOpen:');
    expect(sceneSrc).toContain('this.pactReplaceModal?.close()');
    expect(sceneSrc).toContain('const pactReplaceModal = this.pactReplaceModal;');
    expect(sceneSrc).toContain('this.pactReplaceModal = null;');
    expect(sceneSrc).toContain('pactReplaceModal?.destroy()');

    const modalSrc = fs.readFileSync(path.resolve('src/ui/pactReplaceModal.ts'), 'utf8');
    expect(modalSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/);
    expect(modalSrc).not.toMatch(/野兽|收服|驯兽|捕兽|精灵|捕获|捕捉|抓捕|图鉴|道馆|训练家|训练师/);
  });
});
