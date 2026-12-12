import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import type { ElementId } from '../src/render/palette';
import { mountCodexModal } from '../src/ui/codexModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];

  public get isConnected(): boolean {
    return this.parentNode !== null;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.parentElement = this instanceof FakeElement ? this : null;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
      child.parentElement = null;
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

  public add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.toggle(t, true);
    }
  }

  public remove(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.toggle(t, false);
    }
  }

  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).filter(Boolean).includes(token);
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
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = -1;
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
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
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

  public dispatchEvent(ev: { type: string; target?: FakeElement }): void {
    const target = ev.target ?? this;
    let cur: FakeElement | null = this;
    while (cur !== null) {
      const fns = [...cur.listeners].filter((l) => l.type === ev.type);
      for (const entry of fns) {
        entry.listener({
          ...ev,
          target,
          currentTarget: cur,
          stopPropagation: () => {},
          preventDefault: () => {},
        });
      }
      cur = cur.parentElement;
    }
  }

  public focus(): void {
    if (activeDocState) {
      activeDocState.activeElement = this;
    }
  }

  public blur(): void {
    if (activeDocState && activeDocState.activeElement === this) {
      activeDocState.activeElement = null;
    }
  }

  public select(): void {}
  public scrollIntoView(): void {}

  public getClientRects(): readonly { readonly width: number }[] {
    return this.hidden ? [] : [{ width: 100 }];
  }

  public getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 0, height: 0 };
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (matchesSelector(cur, selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return this.findAll((el) => parts.some((p) => matchesSelector(el, p)));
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
    for (const child of this.children) {
      visit(child);
    }
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return {
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      setTransform: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      rect: noop,
      roundRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      drawImage: noop,
      setLineDash: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 24 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
    } as unknown as CanvasRenderingContext2D;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.tabIndex = 0;
  }
}

function matchesSelector(el: FakeElement, sel: string): boolean {
  if (sel.includes('data-reset-filters')) {
    return el.tagName === 'BUTTON' && el.dataset.resetFilters !== undefined;
  }
  if (sel.includes('data-skip-species-id')) {
    return el.tagName === 'BUTTON' && el.dataset.skipSpeciesId !== undefined;
  }
  if (sel.includes('data-toggle-undiscovered')) {
    return el.tagName === 'BUTTON' && el.dataset.toggleUndiscovered !== undefined;
  }
  if (sel.includes('data-species-id')) {
    return el.tagName === 'BUTTON' && el.dataset.speciesId !== undefined;
  }
  if (sel.includes('data-filter-kind')) {
    return el.tagName === 'BUTTON' && el.dataset.filterKind !== undefined;
  }
  if (sel.includes('input:not([disabled])')) {
    return el.tagName === 'INPUT' && !el.disabled;
  }
  if (sel.includes('button:not([disabled])')) {
    return el.tagName === 'BUTTON' && !el.disabled;
  }
  if (sel.includes('[tabindex]:not([tabindex="-1"])')) {
    return el.tabIndex >= 0;
  }
  if (sel.startsWith('.')) {
    return el.classList.contains(sel.slice(1));
  }
  return false;
}

interface FakeDocState {
  activeElement: FakeElement | null;
}

let activeDocState: FakeDocState | null = null;

interface InstalledDom {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly windowListeners: ListenerEntry[];
  readonly docState: FakeDocState;
  dispatchWindowKeyDown(
    key: string,
    mods?: {
      altKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      shiftKey?: boolean;
      isComposing?: boolean;
      target?: FakeElement | null;
    },
  ): { prevented: boolean; stopped: boolean };
  restore(): void;
}

function installFakeDom(): InstalledDom {
  const keys = [
    'Node',
    'Element',
    'HTMLElement',
    'HTMLButtonElement',
    'document',
    'window',
  ] as const;
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of keys) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const host = new FakeElement('div');
  const createdCanvases: FakeElement[] = [];
  const windowListeners: ListenerEntry[] = [];
  const docState: FakeDocState = { activeElement: null };
  activeDocState = docState;

  const fakeDocument = {
    get activeElement(): FakeElement | null {
      return docState.activeElement;
    },
    set activeElement(v: FakeElement | null) {
      docState.activeElement = v;
    },
    createElement(tag: string): FakeElement {
      const lower = tag.toLowerCase();
      const el = lower === 'button' ? new FakeButtonElement() : new FakeElement(lower);
      if (lower === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host,
    createdCanvases,
    windowListeners,
    docState,
    dispatchWindowKeyDown(key, mods = {}) {
      let prevented = false;
      let stopped = false;
      const ev = {
        key,
        altKey: mods.altKey === true,
        ctrlKey: mods.ctrlKey === true,
        metaKey: mods.metaKey === true,
        shiftKey: mods.shiftKey === true,
        isComposing: mods.isComposing === true,
        defaultPrevented: false,
        repeat: false,
        target: mods.target !== undefined ? mods.target : docState.activeElement,
        preventDefault() {
          prevented = true;
          this.defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { prevented, stopped };
    },
    restore() {
      activeDocState = null;
      for (const k of keys) {
        const desc = prev.get(k);
        if (desc) {
          Object.defineProperty(globalThis, k, desc);
        } else {
          Reflect.deleteProperty(globalThis, k);
        }
      }
    },
  };
}

function buildFullRevealedCodex(): CodexView {
  const base = createPreviewViewModelSource('dungeon').getSnapshot().codex;
  const skillsById = new Map(CONTENT_PACK.skills.map((s) => [s.id, s]));
  const speciesById = new Map(CONTENT_PACK.species.map((s) => [s.id, s]));

  const entries: CodexEntryView[] = base.entries.map((entry) => {
    const sp = speciesById.get(entry.speciesId);
    const skills = (sp?.skillIds ?? [])
      .map((id) => skillsById.get(id))
      .filter((s): s is NonNullable<typeof s> => s !== undefined)
      .map((s) => ({
        id: s.id,
        name: s.name,
        trigger: s.trigger === 'active' ? ('active' as const) : ('passive' as const),
        description: s.description,
      }));
    return {
      ...entry,
      discovered: true,
      boundCount: Math.max(1, entry.boundCount),
      skills,
    };
  });

  return {
    ...base,
    discoveredCount: entries.length,
    boundSpeciesCount: entries.length,
    completionPct: 100,
    entries,
  };
}

function typeSearch(input: FakeElement, text: string): void {
  input.value = text;
  input.dispatchEvent({ type: 'input', target: input });
}

function getRenderedSpeciesIds(host: FakeElement): string[] {
  return host
    .findAll((el) => el.tagName === 'BUTTON' && typeof el.dataset.speciesId === 'string')
    .map((el) => el.dataset.speciesId)
    .filter((id): id is string => typeof id === 'string');
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('Track D: 36→48 Species Codex Quick Search, Weakness-Skill Filter & WuXing Counter Readout', () => {
  it('matches revealed species by name, clan, element, habitat, playstyleTip & active/passive skills while strictly NOT leaking undiscovered species secrets', () => {
    activeDom = installFakeDom();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    expect(previewCodex.entries.length).toBeGreaterThanOrEqual(36);

    // Inject hidden skills & playstyleTip even onto an undiscovered species (echo_knell = 钟鸣兽)
    // to prove anti-spoiler guard relies on `discovered || boundCount > 0`, never leaking hidden metadata!
    const targetUndiscoveredId = 'echo_knell';
    const codexWithUndiscoveredBait: CodexView = {
      ...previewCodex,
      entries: previewCodex.entries.map((e) => {
        if (e.speciesId === targetUndiscoveredId) {
          return {
            ...e,
            discovered: false,
            boundCount: 0,
            playstyleTip: '秘密隐藏打法词条_绝不外泄',
            skills: [
              {
                id: 'echo_shatter',
                name: '余音震律',
                trigger: 'active',
                description: '引爆回声并全体挂 1 层「虚弱」_隐藏技能',
              },
            ],
          };
        }
        return e;
      }),
    };

    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    codex.open(codexWithUndiscoveredBait);

    const searchInput = activeDom.host.findByClass('nc-codex-search-input');
    const clearBtn = activeDom.host.findByClass('nc-codex-search-clear');
    expect(searchInput).not.toBeNull();
    expect(searchInput?.tagName).toBe('INPUT');
    expect(searchInput?.type).toBe('search');
    expect(searchInput?.getAttribute('aria-label')).toBe('搜索兽谱夜兽');
    expect(clearBtn).not.toBeNull();
    expect(clearBtn?.hidden).toBe(true);

    // 1. Search revealed species by name ('锈蚀' -> corrode_rust is discovered in preview)
    typeSearch(searchInput!, '  锈蚀  ');
    expect(clearBtn?.hidden).toBe(false);
    expect(getRenderedSpeciesIds(activeDom.host)).toContain('corrode_rust');
    expect(getRenderedSpeciesIds(activeDom.host)).not.toContain('corrode_moss');

    // 2. Search revealed species by active skill name ('冷苔清露' -> corrode_moss)
    typeSearch(searchInput!, '冷苔清露');
    expect(getRenderedSpeciesIds(activeDom.host)).toEqual(['corrode_moss']);

    // 3. Search revealed species by passive skill name ('折锋破壁' -> corrode_rust)
    typeSearch(searchInput!, '折锋破壁');
    expect(getRenderedSpeciesIds(activeDom.host)).toContain('corrode_rust');

    // 4. Search revealed species by playstyleTip / skill description keyword (case-insensitive)
    const mossEntry = codexWithUndiscoveredBait.entries.find((e) => e.speciesId === 'corrode_moss')!;
    const revealedWithCustomTip: CodexView = {
      ...codexWithUndiscoveredBait,
      entries: codexWithUndiscoveredBait.entries.map((e) =>
        e.speciesId === 'corrode_moss'
          ? { ...mossEntry, playstyleTip: 'AlphaTip 挂弱稳控测试词' }
          : e,
      ),
    };
    codex.update(revealedWithCustomTip);
    typeSearch(searchInput!, 'alphatip');
    expect(getRenderedSpeciesIds(activeDom.host)).toEqual(['corrode_moss']);

    // 5. ANTI-SPOILER: Searching undiscovered species name ('钟鸣'), hidden playstyleTip, or hidden skill
    //    MUST NOT match undiscovered echo_knell!
    typeSearch(searchInput!, '钟鸣');
    expect(getRenderedSpeciesIds(activeDom.host)).not.toContain(targetUndiscoveredId);

    typeSearch(searchInput!, '秘密隐藏打法词条_绝不外泄');
    expect(getRenderedSpeciesIds(activeDom.host)).toEqual([]);

    typeSearch(searchInput!, '隐藏技能');
    expect(getRenderedSpeciesIds(activeDom.host)).toEqual([]);

    // 6. Undiscovered species STILL match public non-spoiler metadata ('未知之兽', clan, element, habitat)
    typeSearch(searchInput!, '未知之兽');
    expect(getRenderedSpeciesIds(activeDom.host)).toContain(targetUndiscoveredId);
    expect(getRenderedSpeciesIds(activeDom.host)).not.toContain('corrode_moss');

    const knellEntry = codexWithUndiscoveredBait.entries.find((e) => e.speciesId === targetUndiscoveredId)!;
    if (knellEntry.habitatLabel) {
      typeSearch(searchInput!, knellEntry.habitatLabel);
      expect(getRenderedSpeciesIds(activeDom.host)).toContain(targetUndiscoveredId);
    }

    // 7. Clicking clear button restores full list and hides clear button
    clearBtn!.dispatchEvent({ type: 'click', target: clearBtn! });
    expect(searchInput!.value).toBe('');
    expect(clearBtn!.hidden).toBe(true);
    expect(getRenderedSpeciesIds(activeDom.host).length).toBe(codexWithUndiscoveredBait.entries.length);

    // 8. On a full 36-species revealed codex, searching 钟鸣 / 鉴印 / 锈蚀 / 第 2 层 finds exact targets
    codex.update(buildFullRevealedCodex());
    typeSearch(searchInput!, '钟鸣');
    expect(getRenderedSpeciesIds(activeDom.host)).toContain('echo_knell');
    typeSearch(searchInput!, '鉴印');
    expect(getRenderedSpeciesIds(activeDom.host)).toContain('seal_mirror');
    typeSearch(searchInput!, '锈蚀');
    expect(getRenderedSpeciesIds(activeDom.host)).toContain('corrode_rust');
    typeSearch(searchInput!, '第 2 层');
    expect(getRenderedSpeciesIds(activeDom.host).length).toBeGreaterThan(0);

    codex.destroy();
  });

  it('supports / focus shortcut, Escape two-stage clear-before-close, and never hijacks Arrow/Home/End inside search input', () => {
    activeDom = installFakeDom();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const onClose = vi.fn();
    const onUiSound = vi.fn();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, onClose, {
      persistSkipState: false,
      onUiSound,
    });
    codex.open(previewCodex);

    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    const clearBtn = activeDom.host.findByClass('nc-codex-search-clear')!;

    // 1. Pressing '/' when search input is NOT focused focuses searchInput and prevents default
    expect(activeDom.docState.activeElement).not.toBe(searchInput);
    const slashRes = activeDom.dispatchWindowKeyDown('/');
    expect(slashRes.prevented).toBe(true);
    expect(activeDom.docState.activeElement).toBe(searchInput);

    // 2. Pressing '/' while searchInput IS focused does NOT prevent default
    const slashInsideRes = activeDom.dispatchWindowKeyDown('/');
    expect(slashInsideRes.prevented).toBe(false);

    // 3. ArrowLeft/ArrowRight/ArrowUp/ArrowDown/Home/End while searchInput is focused MUST NOT be hijacked
    const selectedBefore = activeDom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId;
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
      const res = activeDom.dispatchWindowKeyDown(key);
      expect(res.prevented, `${key} inside search input must not be prevented`).toBe(false);
    }
    expect(activeDom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe(selectedBefore);

    // 4. Typing query + pressing Escape clears search query & re-renders WITHOUT closing Codex!
    typeSearch(searchInput, '苔蚀');
    expect(getRenderedSpeciesIds(activeDom.host)).toEqual(['corrode_moss']);
    expect(clearBtn.hidden).toBe(false);

    const firstEsc = activeDom.dispatchWindowKeyDown('Escape');
    expect(firstEsc.prevented).toBe(true);
    expect(codex.isOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(searchInput.value).toBe('');
    expect(clearBtn.hidden).toBe(true);
    expect(getRenderedSpeciesIds(activeDom.host).length).toBe(previewCodex.entries.length);

    // 5. Pressing Escape again when search is empty closes Codex as before
    const secondEsc = activeDom.dispatchWindowKeyDown('Escape');
    expect(secondEsc.prevented).toBe(true);
    expect(codex.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);

    // 6. Reopen and verify ArrowRight still navigates cards when searchInput is NOT focused
    codex.open(previewCodex);
    const cardBefore = activeDom.host.findByClass('nc-codex-card--selected')!;
    cardBefore.focus();
    const arrowRes = activeDom.dispatchWindowKeyDown('ArrowRight');
    expect(arrowRes.prevented).toBe(true);
    expect(activeDom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).not.toBe(
      cardBefore.dataset.speciesId,
    );

    codex.destroy();
  });

  it('filters active weakness-applying species via ✦ 挂弱技 toggle while excluding corrode_dissolve, passive-only, non-weakness & undiscovered entries', () => {
    activeDom = installFakeDom();
    const fullCodex = buildFullRevealedCodex();

    // Create a mix: keep echo_knell undiscovered (even with skills injected), and inject '虚弱' into corrode_dissolve description
    const mixedCodex: CodexView = {
      ...fullCodex,
      entries: fullCodex.entries.map((entry) => {
        if (entry.speciesId === 'echo_knell') {
          return { ...entry, discovered: false, boundCount: 0 };
        }
        if (entry.speciesId === 'corrode_rust') {
          return {
            ...entry,
            skills: (entry.skills ?? []).map((sk) =>
              sk.id === 'corrode_dissolve'
                ? { ...sk, description: `${sk.description}（触发被动叠加虚弱测试）` }
                : sk,
            ),
          };
        }
        if (entry.speciesId === 'seal_stele') {
          return {
            ...entry,
            skills: [
              ...(entry.skills ?? []),
              {
                id: 'uni_rubble_ward',
                name: '颓垣返盾',
                trigger: 'passive' as const,
                description: '受击扣血自动凝盾并令来袭者陷入 1 层「虚弱」。',
              },
            ],
          };
        }
        return entry;
      }),
    };

    const onUiSound = vi.fn();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
      onUiSound,
    });
    codex.open(mixedCodex);

    const weaknessChip = activeDom.host
      .findAll((el) => el.tagName === 'BUTTON' && el.classList.contains('nc-filter-chip'))
      .find((el) => el.textContent.includes('挂弱技'));
    expect(weaknessChip).toBeDefined();
    expect(weaknessChip?.textContent).toBe('✦ 挂弱技');
    expect(weaknessChip?.getAttribute('aria-pressed')).toBe('false');

    // Activate ✦ 挂弱技
    weaknessChip!.dispatchEvent({ type: 'click', target: weaknessChip! });
    expect(weaknessChip!.getAttribute('aria-pressed')).toBe('true');
    expect(weaknessChip!.classList.contains('nc-filter-chip--active')).toBe(true);
    expect(onUiSound).toHaveBeenCalledWith('focus');

    const ids = getRenderedSpeciesIds(activeDom.host);
    // Must include canonical active weakness beasts
    expect(ids).toContain('corrode_moss'); // 苔蚀兽
    expect(ids).toContain('echo_eave'); // 檐鸣兽
    expect(ids).toContain('echo_well'); // 井鸣兽 (uni_night_tide)
    expect(ids).toContain('seal_script'); // 篆印兽 (seal_aegis)
    expect(ids).toContain('ember_pine'); // 松烬兽 (ember_sap)
    expect(ids).toContain('ember_beacon'); // 烽烬兽 (ember_smoke)

    // Must exclude corrode_rust (corrode_dissolve is NOT direct active weakness; uni_iron_break is passive!)
    expect(ids).not.toContain('corrode_rust');
    // Must exclude non-weakness species
    expect(ids).not.toContain('seal_stele');
    expect(ids).not.toContain('ember_candle');
    expect(ids).not.toContain('seal_vermilion');
    // Must strictly exclude undiscovered species (never spoil echo_knell!)
    expect(ids).not.toContain('echo_knell');

    // Toggle off restores full list
    weaknessChip!.dispatchEvent({ type: 'click', target: weaknessChip! });
    expect(weaknessChip!.getAttribute('aria-pressed')).toBe('false');
    expect(getRenderedSpeciesIds(activeDom.host).length).toBe(mixedCodex.entries.length);

    codex.destroy();
  });

  it('displays exact canonical WuXing counter/fear pill across all 5 elements (revealed & undiscovered) with zero extra canvases', () => {
    activeDom = installFakeDom();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;

    const expectedByElement: Readonly<
      Record<ElementId, { readonly text: string; readonly title: string }>
    > = {
      metal: {
        text: '克木▲ · 惧火▼',
        title: '五行相克：克制木行（×1.35），惧怕火行（×1.35）',
      },
      wood: {
        text: '克土▲ · 惧金▼',
        title: '五行相克：克制土行（×1.35），惧怕金行（×1.35）',
      },
      earth: {
        text: '克水▲ · 惧木▼',
        title: '五行相克：克制水行（×1.35），惧怕木行（×1.35）',
      },
      water: {
        text: '克火▲ · 惧土▼',
        title: '五行相克：克制火行（×1.35），惧怕土行（×1.35）',
      },
      fire: {
        text: '克金▲ · 惧水▼',
        title: '五行相克：克制金行（×1.35），惧怕水行（×1.35）',
      },
    };

    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    codex.open(previewCodex);

    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    const elements: readonly ElementId[] = ['metal', 'wood', 'earth', 'water', 'fire'];

    // Verify all 5 elements using revealed entries first
    for (const elId of elements) {
      const target = previewCodex.entries.find((e) => e.element === elId && (e.discovered || e.boundCount > 0))
        ?? previewCodex.entries.find((e) => e.element === elId)!;
      const card = activeDom.host.findAll((n) => n.tagName === 'BUTTON' && n.dataset.speciesId === target.speciesId)[0]!;
      card.dispatchEvent({ type: 'click', target: card });

      const pill = detailPane.findByClass('nc-codex-wuxing-pill');
      expect(pill, `WuXing counter pill missing for element ${elId}`).not.toBeNull();
      expect(pill?.textContent).toBe(expectedByElement[elId].text);
      expect(pill?.title).toBe(expectedByElement[elId].title);

      // R9 invariant: strictly 3 canvases in detailPane (portrait + clan emblem + element emblem), ZERO extra canvases!
      const detailCanvases = detailPane.findAll((n) => n.tagName === 'CANVAS');
      expect(detailCanvases.length).toBe(3);
      expect(detailCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
    }

    // Also verify undiscovered entry displays the exact same public WuXing counter/fear pill
    const undiscoveredEntry = previewCodex.entries.find((e) => !e.discovered && e.boundCount === 0)!;
    const undiscCard = activeDom.host.findAll(
      (n) => n.tagName === 'BUTTON' && n.dataset.speciesId === undiscoveredEntry.speciesId,
    )[0]!;
    undiscCard.dispatchEvent({ type: 'click', target: undiscCard });
    const undiscPill = detailPane.findByClass('nc-codex-wuxing-pill');
    expect(undiscPill?.textContent).toBe(expectedByElement[undiscoveredEntry.element].text);
    expect(undiscPill?.title).toBe(expectedByElement[undiscoveredEntry.element].title);
    expect(detailPane.findAll((n) => n.tagName === 'CANVAS').length).toBe(3);

    codex.destroy();
    const leaked = activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(leaked.length).toBe(0);
  });

  it('zeroes detailCanvases on 0-match empty state, resets all filters/search via 清除筛选与搜索, preserves O(1) reopen cache, and cleans up all listeners on destroy()', () => {
    activeDom = installFakeDom();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const onUiSound = vi.fn();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
      onUiSound,
    });
    codex.open(previewCodex);

    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    const clearBtn = activeDom.host.findByClass('nc-codex-search-clear')!;
    const weaknessChip = activeDom.host
      .findAll((el) => el.tagName === 'BUTTON' && el.classList.contains('nc-filter-chip'))
      .find((el) => el.textContent.includes('挂弱技'))!;
    const metalChip = activeDom.host
      .findAll((el) => el.tagName === 'BUTTON' && el.dataset.filterKind === 'element')
      .find((el) => el.dataset.filterValue === 'metal')!;

    // Trigger active filters + impossible search -> 0 matches
    const liveDetailCanvases = detailPane.findAll((n) => n.tagName === 'CANVAS');
    expect(liveDetailCanvases.length).toBe(3);

    metalChip.dispatchEvent({ type: 'click', target: metalChip });
    weaknessChip.dispatchEvent({ type: 'click', target: weaknessChip });
    typeSearch(searchInput, '绝对不存在的夜兽名称XYZ');

    expect(getRenderedSpeciesIds(activeDom.host)).toEqual([]);
    // R9 invariant: renderDetailPanel(null) MUST zero prior detailCanvases!
    for (const c of liveDetailCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // Empty-state reset button appears & resets query + all filters in one click
    const resetBtn = activeDom.host
      .findAll((el) => el.tagName === 'BUTTON')
      .find((el) => el.textContent.includes('清除筛选与搜索'));
    expect(resetBtn).toBeDefined();

    resetBtn!.dispatchEvent({ type: 'click', target: resetBtn! });
    expect(searchInput.value).toBe('');
    expect(clearBtn.hidden).toBe(true);
    expect(weaknessChip.getAttribute('aria-pressed')).toBe('false');
    expect(metalChip.getAttribute('aria-pressed')).toBe('false');
    expect(getRenderedSpeciesIds(activeDom.host).length).toBe(previewCodex.entries.length);
    // Focus stays inside modal after empty-state reset button detaches
    const modalEl = activeDom.host.findByClass('nc-codex-modal')!;
    expect(modalEl.contains(activeDom.docState.activeElement)).toBe(true);

    // O(1) close + reopen preserves cards & canvas count even with active search filter
    typeSearch(searchInput, '苔蚀');
    const cardBeforeReopen = activeDom.host.findByClass('nc-codex-card');
    const canvasCountBeforeReopen = activeDom.createdCanvases.length;
    codex.close();
    codex.open(previewCodex);
    expect(searchInput.value).toBe('苔蚀');
    expect(activeDom.host.findByClass('nc-codex-card')).toBe(cardBeforeReopen);
    expect(activeDom.createdCanvases.length).toBe(canvasCountBeforeReopen);

    // Destroy cleans up ALL listeners (window + searchInput + clearBtn) and zeroes EVERY canvas
    codex.destroy();
    expect(activeDom.windowListeners.length).toBe(0);
    expect(searchInput.listeners.length).toBe(0);
    expect(clearBtn.listeners.length).toBe(0);
    const leaked = activeDom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(leaked.length).toBe(0);
  });

  it('passes zero-forbidden-term originality scan across codexModal.ts & styles.css and enforces >=12px & reduced-motion CSS hygiene', () => {
    const codexSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/codexModal.ts'), 'utf8');
    const stylesSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');

    expect(findForbiddenTerm(codexSrc)).toBeNull();
    expect(findForbiddenTerm(stylesSrc)).toBeNull();

    // New Codex styles exist and stay compact with reduced-motion protection
    expect(stylesSrc).toContain('.nc-codex-search-input');
    expect(stylesSrc).toContain('.nc-codex-search-clear');
    expect(stylesSrc).toContain('.nc-codex-wuxing-pill');
    expect(stylesSrc).toContain('[data-nc-motion="reduced"] .nc-codex-search-input');
  });

  it('RedTeam #1: ignores / when Codex is closed and guards generic editable elements (<textarea>, <input>, <select>, contentEditable) for both / and Arrow/Home/End', () => {
    activeDom = installFakeDom();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;

    // 1. Pressing '/' while Codex is CLOSED must be completely ignored
    const closedSlash = activeDom.dispatchWindowKeyDown('/');
    expect(closedSlash.prevented).toBe(false);
    expect(activeDom.docState.activeElement).not.toBe(searchInput);

    codex.open(previewCodex);

    // 2. Generic editable elements (<textarea>, another <input>, <select>, contentEditable):
    //    both '/' and Arrow/Home/End must NOT be hijacked!
    const externalTextarea = new FakeElement('textarea');
    const externalInput = new FakeElement('input');
    const externalSelect = new FakeElement('select');
    const externalEditable = new FakeElement('div');
    externalEditable.isContentEditable = true;
    activeDom.host.appendChild(externalTextarea);
    activeDom.host.appendChild(externalInput);
    activeDom.host.appendChild(externalSelect);
    activeDom.host.appendChild(externalEditable);
    const selectedBefore = activeDom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId;

    for (const editable of [externalTextarea, externalInput, externalSelect, externalEditable]) {
      editable.focus();
      const slashRes = activeDom.dispatchWindowKeyDown('/');
      expect(slashRes.prevented, `slash on ${editable.tagName} must not be hijacked`).toBe(false);
      expect(activeDom.docState.activeElement).toBe(editable);

      for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
        const navRes = activeDom.dispatchWindowKeyDown(key);
        expect(navRes.prevented, `${key} on ${editable.tagName} must not be hijacked`).toBe(false);
      }
      expect(activeDom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe(selectedBefore);
    }

    // Also guard when event.target is editable even if activeElement is null
    activeDom.docState.activeElement = null;
    expect(activeDom.dispatchWindowKeyDown('/', { target: externalTextarea }).prevented).toBe(false);
    expect(activeDom.dispatchWindowKeyDown('ArrowRight', { target: externalTextarea }).prevented).toBe(false);

    codex.destroy();
  });

  it('RedTeam #2: respects Chinese IME isComposing/Process on Escape and restores focus to searchInput when Escape clears query from searchClearBtn', () => {
    activeDom = installFakeDom();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const onClose = vi.fn();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, onClose, {
      persistSkipState: false,
    });
    codex.open(previewCodex);

    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    const clearBtn = activeDom.host.findByClass('nc-codex-search-clear')!;

    // 1. Chinese IME composition: Escape with isComposing: true (or key === 'Process')
    //    must neither clear search nor close Codex!
    searchInput.focus();
    typeSearch(searchInput, '苔蚀');
    expect(getRenderedSpeciesIds(activeDom.host)).toEqual(['corrode_moss']);

    const imeEsc = activeDom.dispatchWindowKeyDown('Escape', { isComposing: true });
    expect(imeEsc.prevented).toBe(false);
    expect(codex.isOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    expect(searchInput.value).toBe('苔蚀');
    expect(clearBtn.hidden).toBe(false);

    const imeProcess = activeDom.dispatchWindowKeyDown('Process');
    expect(imeProcess.prevented).toBe(false);
    expect(searchInput.value).toBe('苔蚀');
    expect(codex.isOpen()).toBe(true);

    // 2. Pressing Escape while searchClearBtn is focused clears query without closing Codex
    //    AND moves focus to searchInput (never leaves focus stranded on hidden searchClearBtn!)
    clearBtn.focus();
    expect(activeDom.docState.activeElement).toBe(clearBtn);
    const escFromClear = activeDom.dispatchWindowKeyDown('Escape');
    expect(escFromClear.prevented).toBe(true);
    expect(codex.isOpen()).toBe(true);
    expect(searchInput.value).toBe('');
    expect(clearBtn.hidden).toBe(true);
    expect(activeDom.docState.activeElement).toBe(searchInput);

    codex.destroy();
  });

  it('RedTeam #3: clicking 定位 (onGuideLocateClick) resets active search + ✦ 挂弱技 to reveal and select a non-weakness unbound target', () => {
    activeDom = installFakeDom();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const codexTargetingRust: CodexView = {
      ...previewCodex,
      nextTarget: {
        speciesId: 'corrode_rust',
        floorLabel: '第 1 层',
        summary: '第 1 层可遇「锈蚀兽」（曾遭遇未结契，战中按 [P] 结契）',
      },
    };
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    codex.open(codexTargetingRust);

    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    const clearBtn = activeDom.host.findByClass('nc-codex-search-clear')!;
    const weaknessChip = activeDom.host
      .findAll((el) => el.tagName === 'BUTTON' && el.classList.contains('nc-filter-chip'))
      .find((el) => el.textContent.includes('挂弱技'))!;
    weaknessChip.dispatchEvent({ type: 'click', target: weaknessChip });
    typeSearch(searchInput, '苔蚀');
    expect(getRenderedSpeciesIds(activeDom.host)).toEqual(['corrode_moss']);
    expect(getRenderedSpeciesIds(activeDom.host)).not.toContain('corrode_rust');

    const locateBtn = activeDom.host.findByClass('nc-codex-guide-btn')!;
    locateBtn.dispatchEvent({ type: 'click', target: locateBtn });

    expect(searchInput.value).toBe('');
    expect(clearBtn.hidden).toBe(true);
    expect(weaknessChip.getAttribute('aria-pressed')).toBe('false');
    expect(getRenderedSpeciesIds(activeDom.host)).toContain('corrode_rust');
    expect(activeDom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe('corrode_rust');

    codex.destroy();
  });
});
