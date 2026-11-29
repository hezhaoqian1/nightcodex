import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  HUD_BANDS,
  SPRITE_SIZES,
  VIEWPORT,
} from '../src/render/coords';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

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

  public toggle(token: string, force?: boolean): boolean {
    const tokens = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const has = tokens.has(token);
    const shouldHave = force !== undefined ? force : !has;
    if (shouldHave) {
      tokens.add(token);
    } else {
      tokens.delete(token);
    }
    this.el.className = Array.from(tokens).join(' ');
    return shouldHave;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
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

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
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
    // No-op in headless DOM stub
  }

  public getContext(): null {
    return null;
  }

  public closest(selector: string): FakeElement | null {
    if (selector === 'button[data-relic-id]') {
      let cur: FakeNode | null = this;
      while (cur instanceof FakeElement) {
        if (cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
          return cur;
        }
        cur = cur.parentNode;
      }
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
    return (
      this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null
    );
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
  readonly dispatchWindowKey: (key: string, opts?: { defaultPrevented?: boolean; repeat?: boolean; target?: unknown }) => void;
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
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const windowListeners: ListenerEntry[] = [];
  const documentListeners: ListenerEntry[] = [];

  const fakeDocument = {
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
    windowListeners,
    documentListeners,
    dispatchWindowKey(key, opts) {
      const evt = {
        key,
        defaultPrevented: opts?.defaultPrevented ?? false,
        repeat: opts?.repeat ?? false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: opts?.target ?? null,
        preventDefault: () => {
          evt.defaultPrevented = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(evt);
        }
      }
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

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('Battle fixed anchors & stage slot geometry invariants', () => {
  it('maintains strict non-overlap clearance across 1280x720 and 1024x640 breakpoints', () => {
    const { turnOrderRail, foePrimaryPlate, calloutOffsetY, swapLanding } = BATTLE_FIXED_ANCHORS;
    const { allyFront, allyBackSlots, foeFront, foeBackSlots } = BATTLE_STAGE_SLOTS;

    // 1. Turn order rail clears top bar (48px) and stays cleanly above foePrimaryPlate
    const railHalfH = 19;
    expect(turnOrderRail.y - railHalfH).toBeGreaterThanOrEqual(HUD_BANDS.topBarHeight);
    expect(foePrimaryPlate.y - (turnOrderRail.y + railHalfH)).toBeGreaterThanOrEqual(14);

    // 2. foePrimaryPlate stays cleanly above foeFront 128px portrait with room for callouts
    const foeFrontTop = foeFront.y - SPRITE_SIZES.portrait * 0.5;
    const plateBottom = foePrimaryPlate.y + foePrimaryPlate.height;
    expect(foeFrontTop - plateBottom).toBeGreaterThanOrEqual(48);
    expect(calloutOffsetY).toBeLessThan(0);

    // 3. swapLanding coincides with allyFront slot
    expect(swapLanding).toEqual(allyFront);

    // 4. Back foe slot clears foeFront right edge, Minimap bottom (at 1024x640), and bottom Relic Panel
    const backFoe0 = foeBackSlots[0];
    const backSpriteHalf = 42;
    const foeFrontRight = foeFront.x + SPRITE_SIZES.portrait * 0.5;
    expect(backFoe0.x - backSpriteHalf).toBeGreaterThan(foeFrontRight + 24);
    // At 1024x640 (scale 0.8, 32px top letterbox), minimap bottom ~250px -> stage y = (250-32)/0.8 = 272.5
    expect(backFoe0.y - backSpriteHalf).toBeGreaterThan(274);
    // Back foe mini-plate bottom (y + 42 + 8 + 42 = y + 92) stays well above bottom dock (y = 596)
    expect(backFoe0.y + backSpriteHalf + 50).toBeLessThan(VIEWPORT.height - HUD_BANDS.bottomDockHeight - 60);

    // 5. Ally slots have zero pairwise sprite overlap and stay within stage safe bounds
    for (const backAlly of allyBackSlots) {
      expect(backAlly.x - backSpriteHalf).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      const dx = allyFront.x - backAlly.x;
      const dy = allyFront.y - backAlly.y;
      expect(Math.hypot(dx, dy)).toBeGreaterThan(SPRITE_SIZES.portrait * 0.5 + backSpriteHalf + 16);
    }
  });
});

describe('HUD stylesheet hygiene redlines', () => {
  it('enforces >= 12px minimum font size, status-row wrapping, and zero undefined CSS custom properties', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    // Every --nc-fs-* token and any explicit px font-size must be >= 12px
    const fsTokens = Array.from(css.matchAll(/--nc-fs-[a-z0-9-]+:\s*(\d+(?:\.\d+)?)px/gi));
    expect(fsTokens.length).toBeGreaterThan(0);
    for (const match of fsTokens) {
      const px = Number.parseFloat(match[1] ?? '0');
      expect(px).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    const explicitFontMatches = Array.from(css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi));
    for (const match of explicitFontMatches) {
      const px = Number.parseFloat(match[1] ?? '0');
      expect(px).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // Party status row must allow wrapping so 2 status pills + weakness + charge never overflow cards
    expect(css).toMatch(/\.nc-slot-status-row\s*\{[^}]*flex-wrap:\s*wrap/i);

    // Every var(--nc-*) reference (including with fallbacks) must resolve to a defined --nc-* custom property
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    const referencedVars = Array.from(css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi), (m) => m[1]);
    expect(referencedVars.length).toBeGreaterThan(0);
    for (const ref of referencedVars) {
      expect(definedVars.has(ref)).toBe(true);
    }
  });
});

describe('mountHud interactive callbacks, M2-C/M2-D rendering, and teardown hygiene', () => {
  it('renders save notices, status pills, skill raw indices, Tab target toggle, and tears down cleanly', () => {
    activeDom = installFakeDom();
    const callbacks = {
      onSelectPartySlot: vi.fn(),
      onOpenCodex: vi.fn(),
      onToggleMute: vi.fn(),
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onManualSave: vi.fn(),
    };

    const hud = mountHud(activeDom.host as unknown as HTMLElement, callbacks);
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    expect(baseBattleVm.battle).not.toBeNull();
    if (!baseBattleVm.battle || !baseBattleVm.party[0]) {
      throw new Error('Expected preview battle snapshot');
    }

    const richBattle = {
      ...baseBattleVm.battle,
      canFlee: true,
      isBoss: false,
      livingFoeCount: 2,
      selectedTargetName: '苔蚀兽',
      selectedTargetRow: 'back' as const,
      activeSkills: [
        { id: 's0', name: '基础击', keyHint: 'J', skillIndex: 0, castable: true },
        { id: 's2', name: '秘法', keyHint: 'K', skillIndex: 2, costTag: '充2', castable: false, blockedReason: '需充能 2' },
        { id: 's3', name: '燃焰', keyHint: 'L', skillIndex: 3, costTag: '血-10%', castable: true },
      ],
    };

    const richVm: UiViewModel = {
      ...baseBattleVm,
      saveStatusLabel: '⚠ 存档异常',
      saveNotice: { tone: 'warn', text: '⚠ 本地局内存档校验失败' },
      latestEventLine: '#1 这条低语应被高优告警覆盖',
      party: [
        {
          ...baseBattleVm.party[0],
          statuses: [
            { id: 'bad_zero', shortLabel: '无', stacks: 0, duration: 1, tone: 'debuff' },
            { id: 'ember', shortLabel: '烬', stacks: 3, duration: 2, tone: 'ember' },
            { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
          ],
        },
        ...baseBattleVm.party.slice(1),
      ],
      battle: richBattle,
    };

    hud.update(richVm, { isPreview: false });

    // Save status pill and high-priority warn banner
    const saveBtn = activeDom.host.findByClass('nc-save-pill');
    const whisperBar = activeDom.host.findByClass('nc-whisper-bar');
    expect(saveBtn?.hidden).toBe(false);
    expect(saveBtn?.className).toContain('nc-save-pill--warn');
    expect(whisperBar?.textContent).toBe('⚠ 本地局内存档校验失败');
    saveBtn?.dispatch('click');
    expect(callbacks.onManualSave).toHaveBeenCalledTimes(1);

    // Status pills rendered on slot 0
    const statusPillsWrap = activeDom.host.findByClass('nc-status-pills');
    expect(statusPillsWrap?.hidden).toBe(false);
    expect(statusPillsWrap?.children.map((c) => c.textContent)).toEqual(['烬3', '蚀2']);

    // Battle action buttons preserve raw skillIndex [0, 2, 3] and expose [Tab] toggle for 2 living foes
    const actionBtns = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-battle-action-btn'),
    );
    const visibleActions = actionBtns.filter((b) => !b.hidden);
    expect(visibleActions.map((b) => b.textContent)).toEqual([
      '[J] 基础击',
      '[K] 秘法 · 充2 ✕',
      '[L] 燃焰 · 血-10%',
      '[Tab] ◎苔蚀兽·后',
      '[P] 结契 62%',
      '[F] 撤退',
    ]);
    expect(visibleActions[1]?.disabled).toBe(true);

    visibleActions[0]?.dispatch('click');
    visibleActions[2]?.dispatch('click');
    visibleActions[3]?.dispatch('click');
    visibleActions[4]?.dispatch('click');
    visibleActions[5]?.dispatch('click');

    expect(callbacks.onUseSkill).toHaveBeenNthCalledWith(1, 0);
    expect(callbacks.onUseSkill).toHaveBeenNthCalledWith(2, 3);
    expect(callbacks.onCycleTarget).toHaveBeenCalledTimes(1);
    expect(callbacks.onAttemptPact).toHaveBeenCalledTimes(1);
    expect(callbacks.onFlee).toHaveBeenCalledTimes(1);

    // When livingFoeCount drops to 1, boss battle active, and invalid/empty statuses cleared:
    hud.update(
      {
        ...richVm,
        party: [
          {
            ...baseBattleVm.party[0],
            statuses: [
              { id: 'nan_st', shortLabel: '空', stacks: Number.NaN, duration: 1, tone: 'debuff' },
            ],
          },
        ],
        battle: {
          ...richBattle,
          livingFoeCount: 1,
          isBoss: true,
          canFlee: false,
        },
      },
      { isPreview: false },
    );
    expect(statusPillsWrap?.hidden).toBe(true);
    expect(statusPillsWrap?.children.length).toBe(0);
    const targetBtn = activeDom.host.findByClass('nc-battle-action-btn--target');
    expect(targetBtn?.hidden).toBe(true);
    const fleeBtn = actionBtns[actionBtns.length - 1];
    expect(fleeBtn?.disabled).toBe(true);
    expect(fleeBtn?.textContent).toContain('镇守不可撤退');

    // Keyboard shortcuts fire before destroy and respect editable targets
    activeDom.dispatchWindowKey('c');
    activeDom.dispatchWindowKey('m');
    const editableInput = new FakeElement('input');
    activeDom.dispatchWindowKey('c', { target: editableInput });
    expect(callbacks.onOpenCodex).toHaveBeenCalledTimes(1);
    expect(callbacks.onToggleMute).toHaveBeenCalledTimes(1);

    // destroy() must remove root element and zero out ALL global window/document listeners
    hud.destroy();
    expect(activeDom.host.children.length).toBe(0);
    expect(activeDom.windowListeners.length).toBe(0);
    expect(activeDom.documentListeners.length).toBe(0);

    activeDom.dispatchWindowKey('c');
    expect(callbacks.onOpenCodex).toHaveBeenCalledTimes(1);
  });

  it('memoizes relic DOM nodes across unchanged updates, disables fainted party slots, hides buttons on empty activeSkills, and cleans up party slot listeners', () => {
    activeDom = installFakeDom();
    const callbacks = {
      onSelectPartySlot: vi.fn(),
      onOpenCodex: vi.fn(),
      onToggleMute: vi.fn(),
      onUseSkill: vi.fn(),
    };
    const hud = mountHud(activeDom.host as unknown as HTMLElement, callbacks);
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    expect(baseBattleVm.battle).not.toBeNull();
    if (!baseBattleVm.battle) {
      throw new Error('Expected battle snapshot');
    }

    const withRelics: UiViewModel = {
      ...baseBattleVm,
      relics: [
        {
          id: 'relic_test_bell',
          name: '测试玉磬',
          category: 'combat',
          upside: '伤害 +10%',
          downside: '敌意 +5',
          charges: 2,
          active: true,
        },
      ],
      party: baseBattleVm.party.map((u, idx) => (idx === 1 ? { ...u, hp: 0 } : u)),
      battle: {
        ...baseBattleVm.battle,
        activeSkills: [],
      },
    };

    hud.update(withRelics, { isPreview: false });
    const relicBtnBefore = activeDom.host.findByClass('nc-relic-slot');
    expect(relicBtnBefore).not.toBeNull();

    // Second update with identical relics must reuse the exact same relic button node (no DOM teardown / focus drop)
    hud.update(withRelics, { isPreview: false });
    const relicBtnAfter = activeDom.host.findByClass('nc-relic-slot');
    expect(relicBtnAfter).toBe(relicBtnBefore);

    // Fainted party slot (#2, idx 1) must be disabled
    const partyBtns = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-party-slot'),
    );
    expect(partyBtns[1]?.disabled).toBe(true);

    // Explicit empty activeSkills: [] must hide all 3 skill buttons instead of showing enabled fallback buttons
    const visibleSkillBtns = activeDom.host
      .findAll((el) => el.className.split(/\s+/).includes('nc-battle-action-btn'))
      .filter((el) => !el.hidden && (el.textContent.includes('[J]') || el.textContent.includes('[K]') || el.textContent.includes('[L]')));
    expect(visibleSkillBtns).toHaveLength(0);

    // destroy() removes click listeners from all 3 party slot buttons as well
    hud.destroy();
    for (const btn of partyBtns) {
      expect(btn.listeners.length).toBe(0);
    }
  });
});
