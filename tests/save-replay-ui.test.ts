/**
 * Stage 5.3B — Player-Facing NCR1 Replay Code Export & Verify UI Tests
 *
 * Verifies:
 * 1. `SettlementOverlay` renders an optional `导出回放码 (NCR1)` CTA + status pill strictly
 *    when `onExportReplay` is wired, `canExportReplay: true`, and `!isPreview`; copies via
 *    clipboard with async-seq safety, handles errors cleanly, and cleans up on hide/destroy.
 * 2. `ChronicleModal` renders optional `导出本局回放码 (NCR1)` and `核验回放码 (NCR1)` controls
 *    sharing the portable code textarea, respects `isPreview` & `canExportReplay`, verifies
 *    valid & invalid/tampered `NCR1` codes with clear Chinese status copy, and removes all
 *    listeners on `destroy()`.
 * 3. Full `ExploreScene` + `ChronicleModal` + `SettlementOverlay` integration: live steps ->
 *    Chronicle export -> Chronicle verify PASS -> tamper verify FAIL -> post-settlement
 *    export & Base Camp carryover until next embark.
 * 4. Originality redline & CSS `#fff`/`#ffffff` cleanliness.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: { style: { cursor: '' } } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { summarizeMetaChronicle } from '../src/save/chronicle';
import type { StorageLike } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { step, type Direction, type Input, type RunState } from '../src/sim/index';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, SettlementView } from '../src/ui/viewModel';

type ListenerFn = (event?: Record<string, unknown>) => void;

class StubElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public title = '';
  public placeholder = '';
  public rows = 0;
  public hidden = false;
  public disabled = false;
  public readOnly = false;
  public tabIndex = 0;
  public scrollTop = 0;
  public width = 0;
  public height = 0;
  public textContent = '';
  public value = '';
  public dataset: Record<string, string> = {};
  public style: Record<string, string> = {};
  public children: StubElement[] = [];
  public parentNode: StubElement | null = null;
  public isConnected = true;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<ListenerFn>>();
  private readonly classes = new Set<string>();

  public get className(): string {
    return Array.from(this.classes).join(' ');
  }

  public set className(value: string) {
    this.classes.clear();
    for (const token of String(value).split(/\s+/)) {
      if (token.length > 0) {
        this.classes.add(token);
      }
    }
  }

  public readonly classList = {
    add: (...names: string[]) => {
      for (const n of names) {
        if (n) this.classes.add(n);
      }
    },
    remove: (...names: string[]) => {
      for (const n of names) {
        this.classes.delete(n);
      }
    },
    toggle: (name: string, force?: boolean) => {
      if (force === true) {
        this.classes.add(name);
      } else if (force === false) {
        this.classes.delete(name);
      } else if (this.classes.has(name)) {
        this.classes.delete(name);
      } else {
        this.classes.add(name);
      }
      return this.classes.has(name);
    },
    contains: (name: string) => this.classes.has(name),
  };

  public constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get firstChild(): StubElement | null {
    return this.children[0] ?? null;
  }

  public appendChild(child: StubElement): StubElement {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: StubElement): StubElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children = [];
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') {
      this.id = String(value);
    }
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attrs.keys());
  }

  public addEventListener(type: string, fn: ListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set<ListenerFn>();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: ListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  public listenerCount(type?: string): number {
    if (type !== undefined) {
      return this.listeners.get(type)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }

  public click(): void {
    if (this.disabled) {
      return;
    }
    const fns = this.listeners.get('click');
    if (!fns) {
      return;
    }
    for (const fn of [...fns]) {
      fn({ target: this, preventDefault() {}, stopPropagation() {} });
    }
  }

  public dispatch(type: string): void {
    const fns = this.listeners.get(type);
    if (!fns) {
      return;
    }
    for (const fn of [...fns]) {
      fn({ target: this, preventDefault() {}, stopPropagation() {} });
    }
  }

  public select(): void {}
  public focus(): void {
    const doc = (globalThis as unknown as { document?: { activeElement?: unknown } }).document;
    if (doc) {
      doc.activeElement = this;
    }
  }
  public blur(): void {
    const doc = (globalThis as unknown as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) {
      doc.activeElement = null;
    }
  }
  public contains(node: StubElement | null): boolean {
    if (node === null) return false;
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  public getContext(): null {
    return null;
  }
  public hasClass(cls: string): boolean {
    return this.classList.contains(cls);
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
  public findOne(predicate: (el: StubElement) => boolean): StubElement | null {
    return this.findAll(predicate)[0] ?? null;
  }
  public querySelectorAll(selector: string): StubElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    return [];
  }
}

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();
  public readonly ops: string[] = [];

  public getItem(key: string): string | null {
    this.ops.push(`get:${key}`);
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.ops.push(`set:${key}`);
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.ops.push(`remove:${key}`);
    this.store.delete(key);
  }
}

interface TestBrowserEnv {
  readonly root: StubElement;
  readonly externalDialogs: StubElement[];
  readonly storage: MemoryStorage;
  readonly clipboardWrites: string[];
  readonly windowListeners: Map<string, Set<ListenerFn>>;
  readonly setClipboardMode: (mode: 'resolve' | 'reject' | 'missing') => void;
  readonly dispatchKeyDown: (key: string, shiftKey?: boolean) => { prevented: boolean };
  readonly restore: () => void;
}

let activeEnv: TestBrowserEnv | null = null;

function installEnv(search = ''): TestBrowserEnv {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHTMLCanvasElement = (globalThis as Record<string, unknown>).HTMLCanvasElement;

  const root = new StubElement('div');
  root.id = 'app';
  const externalDialogs: StubElement[] = [];
  const storage = new MemoryStorage();
  const clipboardWrites: string[] = [];
  const windowListeners = new Map<string, Set<ListenerFn>>();
  let clipboardMode: 'resolve' | 'reject' | 'missing' = 'resolve';

  const stubDocument = {
    body: root,
    documentElement: new StubElement('html'),
    activeElement: null as StubElement | null,
    visibilityState: 'visible',
    createElement: (tag: string) => new StubElement(tag),
    getElementById: (id: string) => (id === 'app' ? root : null),
    querySelectorAll: (selector: string) => [
      ...root.querySelectorAll(selector),
      ...(selector === '[role="dialog"]'
        ? externalDialogs.filter((el) => el.getAttribute('role') === 'dialog')
        : []),
    ],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const stubWindow = {
    location: { search, href: `http://127.0.0.1:16804/${search}` },
    localStorage: storage,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: ListenerFn) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set<ListenerFn>();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: ListenerFn) => {
      windowListeners.get(type)?.delete(fn);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };

  const setClipboardMode = (mode: 'resolve' | 'reject' | 'missing'): void => {
    clipboardMode = mode;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value:
        mode === 'missing'
          ? {}
          : {
              clipboard: {
                writeText: (text: string) => {
                  if (clipboardMode === 'reject') {
                    return Promise.reject(new Error('Clipboard denied'));
                  }
                  clipboardWrites.push(text);
                  return Promise.resolve();
                },
              },
            },
    });
  };

  (globalThis as Record<string, unknown>).window = stubWindow;
  (globalThis as Record<string, unknown>).document = stubDocument;
  (globalThis as Record<string, unknown>).localStorage = storage;
  setClipboardMode('resolve');
  (globalThis as Record<string, unknown>).HTMLElement = StubElement;
  (globalThis as Record<string, unknown>).HTMLCanvasElement = StubElement;

  const env: TestBrowserEnv = {
    root,
    externalDialogs,
    storage,
    clipboardWrites,
    windowListeners,
    setClipboardMode,
    dispatchKeyDown(key: string, shiftKey = false) {
      let prevented = false;
      const fns = windowListeners.get('keydown');
      if (!fns) return { prevented };
      for (const fn of [...fns]) {
        fn({
          key,
          code: key,
          shiftKey,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          target: stubDocument.activeElement,
          preventDefault() {
            prevented = true;
          },
          stopPropagation() {},
          stopImmediatePropagation() {},
        });
      }
      return { prevented };
    },
    restore() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
      if (prevNavigatorDesc !== undefined) {
        Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).HTMLCanvasElement = prevHTMLCanvasElement;
    },
  };
  activeEnv = env;
  return env;
}

function makeSettlementView(): SettlementView {
  return {
    outcome: 'victory',
    floorReached: 5,
    maxFloor: 5,
    turnsElapsed: 42,
    battlesWon: 12,
    pactsSucceeded: 3,
    pactsAttempted: 4,
    relicsCollected: 4,
    newlyBoundSpecies: [],
    newlyBoundBeasts: [],
    codexBoundCount: 6,
    previousCodexBoundCount: 3,
    codexTotalSpecies: CONTENT_PACK.species.length,
    nextRunBonusPct: 7.1,
    runBonusDeltaLabel: '+3.6%',
    nextTargetHint: null,
    deathCauseName: null,
  };
}

function makeCodexView(): CodexView {
  return {
    boundSpeciesCount: 6,
    discoveredCount: 10,
    totalSpecies: CONTENT_PACK.species.length,
    completionPct: 7,
    globalBonusSummary: '+7.1%',
    globalBonusPct: 7.1,
    entries: [],
  };
}

function findWalkableDirs(state: RunState, count: number): Direction[] {
  const dirs: Direction[] = [];
  let cur = state;
  for (let i = 0; i < count; i += 1) {
    let picked: Direction | null = null;
    for (const dir of ['right', 'down', 'left', 'up'] as const) {
      const next = step(cur, { type: 'move', dir }, CONTENT_PACK);
      if (next.phase === 'explore' && next.stats.stepsTaken > cur.stats.stepsTaken) {
        picked = dir;
        cur = next;
        break;
      }
    }
    if (picked === null) break;
    dirs.push(picked);
  }
  return dirs;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

describe('Stage 5.3B — Player-Facing NCR1 Replay Export & Verify UI', () => {
  it('renders SettlementOverlay replay export button strictly when enabled, copies NCR1 code, and cleans up on hide/destroy', async () => {
    const env = installEnv('');
    const onExportReplay = vi.fn(() => ({
      ok: true as const,
      code: 'NCR1-DEMO-CODE-1234',
      frameCount: 18,
      finalStateHash: 'abcdef1234567890abcdef1234567890',
    }));

    // 1. Legacy caller without onExportReplay -> button hidden
    const legacyCtrl = mountSettlementOverlay(env.root as unknown as HTMLElement, {
      onRestartRun: () => {},
    });
    legacyCtrl.update(makeSettlementView(), makeCodexView(), false);
    const legacyBtn = env.root.findOne((el) => el.hasClass('nc-settlement-replay-btn'));
    expect(legacyBtn?.hidden).toBe(true);
    legacyCtrl.destroy();

    // 2. Wired caller with canExportReplay=false or isPreview=true -> hidden
    const ctrl = mountSettlementOverlay(env.root as unknown as HTMLElement, {
      onRestartRun: () => {},
      onReturnToBaseCamp: () => {},
      onExportReplay,
    });
    ctrl.update(makeSettlementView(), makeCodexView(), false, { canExportReplay: false });
    const replayBtn = env.root.findOne((el) => el.hasClass('nc-settlement-replay-btn'))!;
    const replayStatus = env.root.findOne((el) => el.hasClass('nc-settlement-replay-status'))!;
    expect(replayBtn.hidden).toBe(true);
    expect(replayStatus.hidden).toBe(true);

    ctrl.update(makeSettlementView(), makeCodexView(), true, { canExportReplay: true });
    expect(replayBtn.hidden).toBe(true);

    // 3. Live with canExportReplay=true -> visible, clicking exports & copies to clipboard
    ctrl.update(makeSettlementView(), makeCodexView(), false, {
      canExportReplay: true,
      replayFrameCount: 18,
    });
    expect(replayBtn.hidden).toBe(false);
    expect(replayBtn.disabled).toBe(false);
    expect(replayBtn.title).toContain('18 步');
    expect(replayBtn.getAttribute('aria-label')).toContain('18 步');

    replayBtn.click();
    await Promise.resolve();
    expect(onExportReplay).toHaveBeenCalledTimes(1);
    expect(env.clipboardWrites).toEqual(['NCR1-DEMO-CODE-1234']);
    expect(replayStatus.hidden).toBe(false);
    expect(replayStatus.textContent).toContain('18 步');
    expect(replayStatus.textContent).toContain('abcdef12');

    // 3b. Clipboard rejection & missing clipboard degrade cleanly without throwing
    env.setClipboardMode('reject');
    replayBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(replayStatus.textContent).toContain('请在夜行志内复制');
    env.setClipboardMode('missing');
    replayBtn.click();
    expect(replayStatus.textContent).toContain('请在夜行志内复制');
    env.setClipboardMode('resolve');

    // 3c. Export failure reason renders localized Chinese error tone
    onExportReplay.mockReturnValueOnce({ ok: false as const, reason: 'resumed_mid_run' } as never);
    replayBtn.click();
    expect(replayStatus.hasClass('nc-settlement-replay-status--error')).toBe(true);
    expect(replayStatus.textContent).toContain('续玩残局');

    // 3d. Tab trap includes replayBtn and yields to external document-level dialogs
    const doc = (globalThis as unknown as { document: { activeElement: StubElement | null } }).document;
    doc.activeElement = replayBtn;
    const focusSpy = vi.spyOn(env.root.findOne((el) => el.hasClass('nc-settlement-basecamp-btn'))!, 'focus');
    expect(env.dispatchKeyDown('Tab', false).prevented).toBe(true);
    expect(focusSpy).toHaveBeenCalled();

    const extDlg = new StubElement('section');
    extDlg.setAttribute('role', 'dialog');
    extDlg.hidden = false;
    env.externalDialogs.push(extDlg);
    expect(env.dispatchKeyDown('Tab', false).prevented).toBe(false);
    env.externalDialogs.length = 0;

    // 4. Closing settlement resets replayStatus cleanly
    ctrl.update(null, makeCodexView(), false);
    expect(replayStatus.hidden).toBe(true);

    ctrl.destroy();
    expect(replayBtn.listenerCount()).toBe(0);
  });

  it('renders ChronicleModal replay export/verify actions, handles preview/unavailable guards, formats ok & error verification statuses, and cleans listeners on destroy', async () => {
    const env = installEnv('');
    const summary = summarizeMetaChronicle(null);

    // 1. Legacy caller without replay callbacks -> buttons hidden
    const legacyModal = mountChronicleModal(env.root as unknown as HTMLElement, {});
    legacyModal.open(summary, { isPreview: false });
    expect(env.root.findOne((el) => el.hasClass('nc-chronicle-replay-export-btn'))?.hidden).toBe(
      true,
    );
    expect(env.root.findOne((el) => el.hasClass('nc-chronicle-replay-verify-btn'))?.hidden).toBe(
      true,
    );
    legacyModal.destroy();

    // 2. Wired callbacks
    const onExportReplay = vi.fn(() => ({
      ok: true as const,
      code: 'NCR1-CHRONICLE-CODE',
      frameCount: 9,
      seed: 20260915,
      finalStateHash: '1234567890abcdef1234567890abcdef',
    }));
    const onVerifyReplay = vi.fn((code: string) => {
      if (code === 'NCR1-CHRONICLE-CODE') {
        return {
          ok: true as const,
          seed: 20260915,
          frameCount: 9,
          peakFloor: 2,
          finalPhase: 'victory',
          finalStateHash: '1234567890abcdef1234567890abcdef',
        };
      }
      if (code === 'NCR1-DIVERGED') {
        return {
          ok: false as const,
          stage: 'verify' as const,
          reason: 'checkpoint_hash_mismatch',
          firstDivergenceFrame: 4,
        };
      }
      return {
        ok: false as const,
        stage: 'decode' as const,
        reason: 'checksum_mismatch',
      };
    });

    const modal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onExportReplay,
      onVerifyReplay,
    });

    // Preview mode locks both replay buttons
    modal.open(summary, { isPreview: true, canExportReplay: true });
    const exportReplayBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-replay-export-btn'))!;
    const verifyReplayBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-replay-verify-btn'))!;
    const inputEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const statusEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
    expect(exportReplayBtn.disabled).toBe(true);
    expect(verifyReplayBtn.disabled).toBe(true);

    // Live mode with canExportReplay=false -> export disabled with explicit reason tooltip, verify enabled
    modal.update(summary, {
      isPreview: false,
      canExportReplay: false,
      replayUnavailableReason: 'awaiting_embark',
    });
    expect(exportReplayBtn.disabled).toBe(true);
    expect(exportReplayBtn.title).toContain('尚未提灯出征');
    expect(exportReplayBtn.getAttribute('aria-label')).toContain('尚未提灯出征');
    expect(verifyReplayBtn.disabled).toBe(false);
    expect(verifyReplayBtn.title).toContain('逐帧复演');

    // Live mode with canExportReplay=true -> export shows live step count tooltip, fills textarea + copies + updates status
    modal.update(summary, {
      isPreview: false,
      canExportReplay: true,
      replayFrameCount: 9,
      replayUnavailableReason: null,
    });
    expect(exportReplayBtn.disabled).toBe(false);
    expect(exportReplayBtn.title).toContain('9 步');
    expect(exportReplayBtn.getAttribute('aria-label')).toContain('9 步');
    exportReplayBtn.click();
    await Promise.resolve();
    expect(inputEl.value).toBe('NCR1-CHRONICLE-CODE');
    expect(env.clipboardWrites).toContain('NCR1-CHRONICLE-CODE');
    expect(statusEl.textContent).toContain('20260915');
    expect(statusEl.textContent).toContain('9 步');
    expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);

    // Verify valid code in textarea -> PASS status
    verifyReplayBtn.click();
    expect(onVerifyReplay).toHaveBeenCalledWith('NCR1-CHRONICLE-CODE');
    expect(statusEl.textContent).toContain('回放核验通过');
    expect(statusEl.textContent).toContain('第 2 层');
    expect(statusEl.textContent).toContain('12345678');
    expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);

    // Verify diverged code -> reports divergence frame cleanly
    inputEl.value = 'NCR1-DIVERGED';
    verifyReplayBtn.click();
    expect(statusEl.textContent).toContain('第 4 帧');
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);

    // Verify unsupported_version & oversized -> distinct localized diagnostics
    onVerifyReplay.mockReturnValueOnce({
      ok: false as const,
      stage: 'decode' as const,
      reason: 'unsupported_version',
    });
    inputEl.value = 'NCR2-0123456789abcdef-e30';
    verifyReplayBtn.click();
    expect(statusEl.textContent).toContain('不支持该回放码版本');
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);

    onVerifyReplay.mockReturnValueOnce({
      ok: false as const,
      stage: 'decode' as const,
      reason: 'oversized',
    });
    inputEl.value = 'NCR1-OVERSIZED';
    verifyReplayBtn.click();
    expect(statusEl.textContent).toContain('长度超出上限');
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);

    // Verify empty input -> error status without invoking callback
    inputEl.value = '   ';
    const prevCalls = onVerifyReplay.mock.calls.length;
    verifyReplayBtn.click();
    expect(onVerifyReplay).toHaveBeenCalledTimes(prevCalls);
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);

    // [Stage 6.4] Cross-code guidance: pasting NC1 into Verify Replay or NCR1 into Import Backup guides player directly
    expect(inputEl.placeholder).toContain('NCR1');
    const importMergeBtn = env.root.findOne((el) => el.dataset.action === 'import-merge')!;
    const onImportSpy = vi.fn(() => ({ ok: false as const, reason: 'invalid_format' as const }));
    modal.destroy();

    const crossModal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onImportBackup: onImportSpy,
      onExportReplay,
      onVerifyReplay,
    });
    crossModal.open(summary, { isPreview: false, canExportReplay: true });
    const crossInput = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const crossStatus = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
    const crossImportBtn = env.root.findOne((el) => el.dataset.action === 'import-merge')!;
    const crossVerifyBtn = env.root.findOne((el) => el.dataset.action === 'verify-replay')!;

    crossInput.value = 'NCR1-0123456789abcdef-payload';
    crossImportBtn.click();
    expect(onImportSpy).not.toHaveBeenCalled();
    expect(crossStatus.textContent).toContain('NCR1 回放码');
    expect(crossStatus.textContent).toContain('核验回放码');
    expect(crossStatus.hasClass('nc-chronicle-backup-status--error')).toBe(true);

    // Malformed 'NCR-no-digit' does NOT trigger false NCR1 cross-code hint; falls through to import callback
    crossInput.value = 'NCR-no-digit';
    crossImportBtn.click();
    expect(onImportSpy).toHaveBeenCalledTimes(1);

    const verifyCallsBeforeCross = onVerifyReplay.mock.calls.length;
    crossInput.value = 'NC1-0123456789abcdef-payload';
    crossVerifyBtn.click();
    expect(onVerifyReplay).toHaveBeenCalledTimes(verifyCallsBeforeCross);
    expect(crossStatus.textContent).toContain('NC1 跨设备备份码');
    expect(crossStatus.textContent).toContain('合并导入');
    expect(crossStatus.hasClass('nc-chronicle-backup-status--error')).toBe(true);

    // Updating canExportReplay without replayFrameCount/reason MUST NOT leak stale tooltip values
    crossModal.update(summary, {
      isPreview: false,
      canExportReplay: true,
      replayFrameCount: 9,
      replayUnavailableReason: null,
    });
    const crossExportBtn = env.root.findOne((el) => el.dataset.action === 'export-replay')!;
    expect(crossExportBtn.title).toContain('9 步');
    crossModal.update(summary, { isPreview: false, canExportReplay: true });
    expect(crossExportBtn.title).not.toContain('9 步');
    crossModal.update(summary, {
      isPreview: false,
      canExportReplay: false,
      replayUnavailableReason: 'awaiting_embark',
    });
    expect(crossExportBtn.title).toContain('尚未提灯出征');
    crossModal.update(summary, { isPreview: false, canExportReplay: false });
    expect(crossExportBtn.title).not.toContain('尚未提灯出征');

    // [Stage 7.1] Active save slot & storage footprint label renders cleanly in ChronicleModal backup header
    const backupMetaEl = env.root.findAll((el) => el.hasClass('nc-chronicle-section-meta')).pop()!;
    expect(backupMetaEl.textContent).toBe('防篡改校验 · 本地导入导出');
    crossModal.update(summary, {
      isPreview: false,
      canExportReplay: true,
      activeSaveSlotId: 1,
      activeSlotStorageChars: 2560,
    });
    expect(backupMetaEl.textContent).toContain('当前档位 2');
    expect(backupMetaEl.textContent).toContain('2.5 KiB');
    crossModal.update(summary, {
      isPreview: false,
      canExportReplay: true,
      activeSaveSlotId: 0,
      activeSlotStorageChars: 512,
    });
    expect(backupMetaEl.textContent).toContain('当前档位 1');
    expect(backupMetaEl.textContent).toContain('512 B');

    // Preview mode must suppress live slot footprint label even if slot metadata is passed
    crossModal.update(summary, {
      isPreview: true,
      canExportReplay: false,
      activeSaveSlotId: 0,
      activeSlotStorageChars: 512,
    });
    expect(backupMetaEl.textContent).toBe('防篡改校验 · 本地导入导出');

    crossModal.destroy();

    // [Stage 7.2] Dedicated ChronicleModal unit checks for verified replay summary & same-seed embark lifecycle
    const onStartRunWithSeed = vi.fn();
    const seedVerifySpy = vi.fn(() => ({
      ok: true as const,
      seed: 0,
      frameCount: 12,
      peakFloor: 4,
      finalPhase: 'victory',
      finalStateHash: 'fedcba9876543210',
      difficultyId: 'ashen',
      starterSpeciesIds: ['cinder_cub', 'tide_wisp'],
    }));
    const seedModal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onVerifyReplay: seedVerifySpy,
      onStartRunWithSeed,
    });
    const speciesMap = new Map<string, string>([
      ['cinder_cub', '烬爪'],
      ['tide_wisp', '潮影'],
    ]);
    seedModal.open(summary, {
      isPreview: false,
      canStartSeedRun: true,
      speciesNameById: speciesMap,
    });
    const unitSeedInput = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const unitSeedStatus = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
    const unitVerifyBtn = env.root.findOne((el) => el.dataset.action === 'verify-replay')!;
    const unitSeedBtn = env.root.findOne((el) => el.dataset.action === 'start-seed-run')!;
    expect(unitSeedBtn.hidden).toBe(true);

    unitSeedInput.value = 'NCR1-ZERO-SEED';
    unitVerifyBtn.click();
    expect(unitSeedStatus.textContent).toContain('凯旋');
    expect(unitSeedStatus.textContent).toContain('灰烬深夜');
    expect(unitSeedStatus.textContent).toContain('烬爪 / 潮影');
    expect(unitSeedBtn.hidden).toBe(false);
    expect(unitSeedBtn.disabled).toBe(false);
    expect(unitSeedBtn.textContent).toBe('按种子 0 启程');

    // Failed subsequent verify must immediately hide the seed button
    seedVerifySpy.mockReturnValueOnce({
      ok: false as const,
      stage: 'decode' as const,
      reason: 'checksum_mismatch',
    } as unknown as ReturnType<typeof seedVerifySpy>);
    unitSeedInput.value = 'NCR1-BAD';
    unitVerifyBtn.click();
    expect(unitSeedBtn.hidden).toBe(true);

    // Editing textarea invalidates stale verified seed immediately and restores focus if seed button was focused
    unitSeedInput.value = 'NCR1-ZERO-SEED';
    unitVerifyBtn.click();
    expect(unitSeedBtn.hidden).toBe(false);
    unitSeedBtn.focus();
    expect((globalThis.document as unknown as { activeElement?: unknown }).activeElement).toBe(
      unitSeedBtn,
    );
    unitSeedInput.value = 'NCR1-EDITED-UNVERIFIED';
    unitSeedInput.dispatch('input');
    expect(unitSeedBtn.hidden).toBe(true);
    expect((globalThis.document as unknown as { activeElement?: unknown }).activeElement).toBe(
      unitVerifyBtn,
    );

    // Disabling a focused seed button via update(canStartSeedRun: false) shifts focus cleanly to verify button
    unitSeedInput.value = 'NCR1-ZERO-SEED';
    unitVerifyBtn.click();
    expect(unitSeedBtn.hidden).toBe(false);
    expect(unitSeedBtn.disabled).toBe(false);
    unitSeedBtn.focus();
    seedModal.update(summary, { isPreview: false, canStartSeedRun: false });
    expect(unitSeedBtn.disabled).toBe(true);
    expect((globalThis.document as unknown as { activeElement?: unknown }).activeElement).toBe(
      unitVerifyBtn,
    );

    // Re-verify -> switch to preview mode while focused -> must hide, move focus to closeBtn & block click
    seedModal.update(summary, { isPreview: false, canStartSeedRun: true });
    unitSeedInput.value = 'NCR1-ZERO-SEED';
    unitVerifyBtn.click();
    expect(unitSeedBtn.hidden).toBe(false);
    unitSeedBtn.focus();
    seedModal.update(summary, { isPreview: true, canStartSeedRun: true });
    expect(unitSeedBtn.hidden).toBe(true);
    const unitCloseBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-close-btn'))!;
    expect(unitCloseBtn).not.toBeNull();
    expect((globalThis.document as unknown as { activeElement?: unknown }).activeElement).toBe(
      unitCloseBtn,
    );
    unitSeedBtn.click();
    expect(onStartRunWithSeed).not.toHaveBeenCalled();

    // Return to live, verify, click enabled seed button -> closes modal & forwards exact seed 0
    seedModal.update(summary, { isPreview: false, canStartSeedRun: true });
    unitSeedInput.value = 'NCR1-ZERO-SEED';
    unitVerifyBtn.click();
    expect(unitSeedBtn.hidden).toBe(false);
    unitSeedBtn.click();
    expect(seedModal.isOpen()).toBe(false);
    expect(onStartRunWithSeed).toHaveBeenCalledTimes(1);
    expect(onStartRunWithSeed).toHaveBeenCalledWith(0);

    seedModal.destroy();
    expect(unitSeedBtn.listenerCount()).toBe(0);
    expect(unitSeedInput.listenerCount('input')).toBe(0);

    // [Stage 7.5] Inline 2-step replace-import confirmation with NC1 pre-import inspection & downgrade warning
    const onInspectBackup = vi.fn((code: string) => {
      if (code === 'NC1-DOWNGRADE') {
        return {
          ok: true as const,
          incoming: {
            runsAttempted: 1,
            runsCompleted: 0,
            bestFloor: 2,
            boundSpeciesCount: 3,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 0,
          },
          current: {
            runsAttempted: 8,
            runsCompleted: 5,
            bestFloor: 5,
            boundSpeciesCount: 18,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 2,
          },
          isDowngradeVsCurrent: true,
        };
      }
      if (code === 'NC1-UPGRADE') {
        return {
          ok: true as const,
          incoming: {
            runsAttempted: 12,
            runsCompleted: 9,
            bestFloor: 5,
            boundSpeciesCount: 24,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 3,
          },
          current: {
            runsAttempted: 8,
            runsCompleted: 5,
            bestFloor: 5,
            boundSpeciesCount: 18,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 2,
          },
          isDowngradeVsCurrent: false,
        };
      }
      return { ok: false as const, reason: 'checksum_mismatch' };
    });
    const onReplaceImportSpy = vi.fn((_code: string, mode: 'merge' | 'replace') => ({
      ok: true as const,
      mode,
    }));
    const inspectModal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onInspectBackup,
      onImportBackup: onReplaceImportSpy,
    });
    inspectModal.open(summary, { isPreview: false });
    const inspInput = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const inspStatus = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
    const inspReplaceBtn = env.root.findOne((el) => el.dataset.action === 'import-replace')!;

    // 1st click on downgrade NC1 arms confirmation WITHOUT writing and shows side-by-side downgrade warning
    inspInput.value = 'NC1-DOWNGRADE';
    inspReplaceBtn.click();
    expect(onReplaceImportSpy).not.toHaveBeenCalled();
    expect(inspReplaceBtn.textContent).toBe('确认覆盖导入');
    expect(inspReplaceBtn.getAttribute('data-confirm-armed')).toBe('true');
    expect(inspStatus.textContent).toContain('低于当前档案');
    expect(inspStatus.textContent).toContain('3/84');
    expect(inspStatus.textContent).toContain('18/84');

    // Editing textarea disarms confirmation immediately
    inspInput.value = 'NC1-UPGRADE';
    inspInput.dispatch('input');
    expect(inspReplaceBtn.textContent).toBe('覆盖导入');
    expect(inspReplaceBtn.getAttribute('data-confirm-armed')).toBeNull();

    // Re-arm with NC1-UPGRADE -> Escape disarms without closing modal
    inspReplaceBtn.click();
    expect(inspReplaceBtn.textContent).toBe('确认覆盖导入');
    expect(inspStatus.textContent).toContain('24/84');
    expect(inspStatus.hasClass('nc-chronicle-backup-status--ok')).toBe(true);
    const keydownListeners = env.windowListeners.get('keydown')!;
    for (const fn of [...keydownListeners]) {
      fn({
        key: 'Escape',
        code: 'Escape',
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        target: inspReplaceBtn,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() {},
      });
    }
    expect(inspectModal.isOpen()).toBe(true);
    expect(inspReplaceBtn.textContent).toBe('覆盖导入');
    expect(onReplaceImportSpy).not.toHaveBeenCalled();

    // 1st click arms, 2nd click with same code commits replace once and disarms
    inspReplaceBtn.click();
    expect(inspReplaceBtn.textContent).toBe('确认覆盖导入');
    inspReplaceBtn.click();
    expect(onReplaceImportSpy).toHaveBeenCalledTimes(1);
    expect(onReplaceImportSpy).toHaveBeenCalledWith('NC1-UPGRADE', 'replace');
    expect(inspReplaceBtn.textContent).toBe('覆盖导入');

    // Invalid code shows error and never arms
    inspInput.value = 'NC1-TAMPERED';
    inspReplaceBtn.click();
    expect(inspReplaceBtn.textContent).toBe('覆盖导入');
    expect(inspStatus.hasClass('nc-chronicle-backup-status--error')).toBe(true);
    expect(onReplaceImportSpy).toHaveBeenCalledTimes(1);

    inspectModal.destroy();
    expect(importMergeBtn).toBeDefined();
    expect(exportReplayBtn.listenerCount()).toBe(0);
    expect(verifyReplayBtn.listenerCount()).toBe(0);
  });

  it('integrates ExploreScene + ChronicleModal + SettlementOverlay end-to-end for live export & verification', async () => {
    const env = installEnv('?seed=20260915');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as {
      runState: RunState | null;
      dispatch(input: Input): void;
      openChronicle(): void;
      openBaseCampFromSettlement(): void;
      chronicleModal: ReturnType<typeof mountChronicleModal> | null;
    };

    try {
      const dirs = findWalkableDirs(priv.runState!, 3);
      for (const dir of dirs) {
        priv.dispatch({ type: 'move', dir });
      }
      priv.dispatch({ type: 'wait' });

      // Open Chronicle and export live run NCR1 code via UI button
      priv.openChronicle();
      const exportBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-replay-export-btn'))!;
      const verifyBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-replay-verify-btn'))!;
      const textarea = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
      const statusEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;

      expect(exportBtn.hidden).toBe(false);
      expect(exportBtn.disabled).toBe(false);
      exportBtn.click();
      await Promise.resolve();
      expect(textarea.value.startsWith('NCR1-')).toBe(true);
      expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);

      // Immediately verify the exported NCR1 code via UI button -> zero storage mutation & PASS
      env.storage.ops.length = 0;
      verifyBtn.click();
      expect(statusEl.textContent).toContain('回放核验通过');
      expect(statusEl.textContent).toContain('20260915');
      expect(statusEl.textContent).toContain(`${dirs.length + 1} 步`);
      expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);
      expect(env.storage.ops.length).toBe(0);

      // Tamper 1 char -> Chronicle verify rejects cleanly
      const mid = Math.floor(textarea.value.length / 2);
      const flipped = textarea.value[mid] === 'A' ? 'B' : 'A';
      textarea.value = textarea.value.slice(0, mid) + flipped + textarea.value.slice(mid + 1);
      verifyBtn.click();
      expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);

      // Returning to Base Camp keeps the just-played run exportable in Chronicle until next embark
      priv.chronicleModal?.close();
      // Terminal settlement overlay shows `导出回放码 (NCR1)` and exports verifiable NCR1 code on real click
      const privFull = scene as unknown as {
        runState: RunState | null;
        refreshViewModel: () => void;
      };
      privFull.runState = { ...privFull.runState!, phase: 'gameover' };
      privFull.refreshViewModel();
      const settlementReplayBtn = env.root.findOne((el) => el.hasClass('nc-settlement-replay-btn'))!;
      const settlementStatus = env.root.findOne((el) => el.hasClass('nc-settlement-replay-status'))!;
      expect(settlementReplayBtn.hidden).toBe(false);
      env.clipboardWrites.length = 0;
      settlementReplayBtn.click();
      await Promise.resolve();
      expect(env.clipboardWrites.length).toBe(1);
      expect(env.clipboardWrites[0]!.startsWith('NCR1-')).toBe(true);
      expect(scene.verifyRunReplayCode(env.clipboardWrites[0]!).ok).toBe(true);
      expect(settlementStatus.hidden).toBe(false);
      expect(settlementStatus.textContent).toContain('已复制本局 NCR1 回放码');

      priv.openBaseCampFromSettlement();
      expect(scene.canExportCurrentRunReplay()).toBe(true);

      // [Stage 7.2] Rich verified NCR1 run summary & safe one-click same-seed embark!
      const validCode = env.clipboardWrites[0]!;
      // Re-open Chronicle in Base Camp -> verify valid NCR1 -> shows rich summary (outcome, difficulty, starter names)
      // and enables contextual `按种子 20260915 启程` button!
      priv.openChronicle();
      const seedRunBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-replay-seed-btn'))!;
      expect(seedRunBtn).not.toBeNull();
      expect(seedRunBtn.hidden).toBe(true); // hidden until a replay verifies cleanly

      textarea.value = validCode;
      verifyBtn.click();
      expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);
      expect(statusEl.textContent).toContain('常规夜行');
      expect(statusEl.textContent).toContain('队伍');
      expect(seedRunBtn.hidden).toBe(false);
      expect(seedRunBtn.disabled).toBe(false);
      expect(seedRunBtn.textContent).toContain('20260915');

      // Clicking `按种子 20260915 启程` closes Chronicle and launches a fresh frame-0 run with exact seed 20260915!
      // First verify out-of-bounds / negative / fractional seeds fail closed without wrapping or mutating runState
      const privSeedGuard = scene as unknown as {
        handleChronicleStartSeedRun(seed: number): void;
      };
      const stateBeforeInvalidSeed = priv.runState;
      privSeedGuard.handleChronicleStartSeedRun(-1);
      privSeedGuard.handleChronicleStartSeedRun(1.5);
      privSeedGuard.handleChronicleStartSeedRun(0x100000000);
      expect(priv.runState).toBe(stateBeforeInvalidSeed);

      seedRunBtn.click();
      expect(priv.chronicleModal?.isOpen()).toBe(false);
      expect(priv.runState?.seed).toBe(20260915);
      expect(priv.runState?.phase).toBe('explore');
      expect(scene.getCurrentRunReplayStatus().frameCount).toBe(0);

      // While mid-run in explore, re-opening Chronicle & verifying keeps `按种子 ... 启程` DISABLED (protects active run!)
      priv.dispatch({ type: 'wait' });
      priv.openChronicle();
      textarea.value = validCode;
      verifyBtn.click();
      expect(seedRunBtn.hidden).toBe(false);
      expect(seedRunBtn.disabled).toBe(true);
      expect(seedRunBtn.title).toContain('进行中');
      const stateBeforeBlockedClick = priv.runState;
      seedRunBtn.click();
      expect(priv.runState).toBe(stateBeforeBlockedClick);

      // [Stage 8.3] Isolated ?seed= mode locks 「复制存档诊断」 with 0 storage ops
      const isolatedDiagBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-diag-btn'));
      expect(isolatedDiagBtn).not.toBeNull();
      expect(isolatedDiagBtn!.disabled).toBe(true);
      const opsBeforeIsolatedDiag = env.storage.ops.length;
      isolatedDiagBtn!.click();
      expect(env.storage.ops.length).toBe(opsBeforeIsolatedDiag);

      // [Audit #3 BLOCKER] Unsaved pending terminal settlement or blocked WAL cleanup MUST block
      // Chronicle same-seed embark so launchHubRun can never silently discard an unsaved victory!
      const privTermGuard = scene as unknown as {
        runState: RunState | null;
        baseCampOpen: boolean;
        pendingTerminalSettlementBaseline: unknown;
        settlementCleanupBlocked: boolean;
        canStartSeedRunFromChronicle(): boolean;
        handleChronicleStartSeedRun(seed: number): void;
      };
      const terminalVictory: RunState = { ...priv.runState!, phase: 'victory' };
      privTermGuard.runState = terminalVictory;
      privTermGuard.baseCampOpen = false;
      privTermGuard.pendingTerminalSettlementBaseline = { runsCompleted: 0 };
      expect(privTermGuard.canStartSeedRunFromChronicle()).toBe(false);
      privTermGuard.handleChronicleStartSeedRun(20261212);
      expect(privTermGuard.runState).toBe(terminalVictory);
      expect(privTermGuard.pendingTerminalSettlementBaseline).not.toBeNull();

      privTermGuard.pendingTerminalSettlementBaseline = null;
      privTermGuard.settlementCleanupBlocked = true;
      expect(privTermGuard.canStartSeedRunFromChronicle()).toBe(false);
      privTermGuard.handleChronicleStartSeedRun(20261212);
      expect(privTermGuard.runState).toBe(terminalVictory);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit #1] reuses cached slot storage usage across repeated refreshViewModel() ticks while ChronicleModal is open and invalidates cleanly on save mutations', async () => {
    const env = installEnv('');
    const scene = new ExploreScene();
    scene.create();
    const priv = scene as unknown as {
      openChronicle(): void;
      refreshViewModel(): void;
      flushSaveManually(): void;
      chronicleModal: ReturnType<typeof mountChronicleModal> | null;
    };

    try {
      priv.openChronicle();
      expect(priv.chronicleModal?.isOpen()).toBe(true);
      const metaEl = env.root.findOne(
        (el) => el.hasClass('nc-chronicle-section-meta') && el.textContent.includes('当前档位 1'),
      )!;
      expect(metaEl).not.toBeNull();
      expect(metaEl.textContent).toContain('占用');

      // Steady-state refreshes while ChronicleModal is open MUST perform 0 redundant localStorage reads
      const opsBeforeSteadyRefresh = env.storage.ops.length;
      for (let i = 0; i < 5; i += 1) {
        priv.refreshViewModel();
      }
      const steadyGetOps = env.storage.ops
        .slice(opsBeforeSteadyRefresh)
        .filter((op) => op.startsWith('get:'));
      expect(steadyGetOps.length).toBe(0);

      // A real save mutation invalidates the cache -> flushSaveManually() re-reads storage ONCE
      // to refresh Chronicle usage, then subsequent steady refreshes perform 0 reads again!
      const opsBeforeSave = env.storage.ops.length;
      priv.flushSaveManually();
      const saveRefreshGetOps = env.storage.ops
        .slice(opsBeforeSave)
        .filter((op) => op.startsWith('get:'));
      expect(saveRefreshGetOps.length).toBeGreaterThan(0);

      const opsAfterSave = env.storage.ops.length;
      for (let i = 0; i < 3; i += 1) {
        priv.refreshViewModel();
      }
      const postSaveSteadyGetOps = env.storage.ops
        .slice(opsAfterSave)
        .filter((op) => op.startsWith('get:'));
      expect(postSaveSteadyGetOps.length).toBe(0);

      // [Stage 8.3] Live ExploreScene wires read-only 「复制存档诊断」 in ChronicleModal
      const diagBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-diag-btn'))!;
      const textarea = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
      const statusEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
      expect(diagBtn).not.toBeNull();
      expect(diagBtn.hidden).toBe(false);
      expect(diagBtn.disabled).toBe(false);
      expect(diagBtn.textContent).toContain('复制存档诊断');

      const opsBeforeDiag = env.storage.ops.length;
      env.clipboardWrites.length = 0;
      diagBtn.click();
      await Promise.resolve();
      const diagOps = env.storage.ops.slice(opsBeforeDiag);
      expect(diagOps.some((op) => op.startsWith('set:') || op.startsWith('remove:'))).toBe(false);
      expect(diagOps.filter((op) => op.startsWith('get:')).length).toBeLessThanOrEqual(19);
      expect(textarea.value).toContain('Nightcodex 存档诊断');
      expect(textarea.value).toContain('档位 1');
      expect(textarea.value).toContain('档位 2');
      expect(textarea.value).toContain('档位 3');
      expect(env.clipboardWrites.length).toBe(1);
      expect(env.clipboardWrites[0]).toBe(textarea.value);
      expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);
      expect(statusEl.textContent).toContain('已复制至剪贴板');
    } finally {
      scene.dispose();
    }
  });

  it('[Stage 8.3] ChronicleModal copy-save-diagnostic button enforces legacy-hidden, preview/isolated lock, disarming, clipboard fallback, fail-closed errors, and destroy cleanup', async () => {
    const env = installEnv('');
    const summary = summarizeMetaChronicle(null);

    // 1. Legacy caller without onCopySaveDiagnostic keeps button hidden
    const legacyModal = mountChronicleModal(env.root as unknown as HTMLElement, {});
    legacyModal.open(summary, { isPreview: false });
    const legacyDiagBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-diag-btn'));
    expect(legacyDiagBtn?.hidden).toBe(true);
    legacyModal.destroy();

    // 2. Wired caller: live click, disarm armed replace, clipboard fallback, null/throw fail-closed, preview lock, cleanup
    let diagReturn: string | null = 'Nightcodex 存档诊断 | 活跃档位: 1 | 总占用: 1.4 KiB (2 项) | 配额状态: 正常';
    let shouldThrow = false;
    const onCopySaveDiagnostic = vi.fn(() => {
      if (shouldThrow) throw new Error('DiagFailure');
      return diagReturn;
    });
    const onInspectBackup = vi.fn(() => ({
      ok: true as const,
      incoming: {
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 1,
        boundSpeciesCount: 1,
        totalSpeciesCount: 84,
        clearedDifficultyCount: 0,
      },
      current: {
        runsAttempted: 5,
        runsCompleted: 2,
        bestFloor: 5,
        boundSpeciesCount: 12,
        totalSpeciesCount: 84,
        clearedDifficultyCount: 1,
      },
      isDowngradeVsCurrent: true,
    }));
    const onImportBackup = vi.fn((_code: string, mode: 'merge' | 'replace') => ({
      ok: true as const,
      mode,
    }));
    const onVerifyReplay = vi.fn(() => ({
      ok: false as const,
      stage: 'decode' as const,
      reason: 'invalid_format',
    }));
    const modal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onInspectBackup,
      onImportBackup,
      onVerifyReplay,
      onCopySaveDiagnostic,
    });
    modal.open(summary, { isPreview: false, canCopySaveDiagnostic: true });

    const diagBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-diag-btn'))!;
    const textarea = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const statusEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
    const mergeBtn = env.root.findOne((el) => el.dataset.action === 'import-merge')!;
    const replaceBtn = env.root.findOne((el) => el.dataset.action === 'import-replace')!;
    const verifyBtn = env.root.findOne((el) => el.dataset.action === 'verify-replay')!;
    const closeBtn = env.root.findOne((el) => el.hasClass('nc-chronicle-close-btn'))!;
    expect(diagBtn.hidden).toBe(false);
    expect(diagBtn.disabled).toBe(false);

    // Arm replace confirmation first -> clicking diagBtn MUST disarm it cleanly
    textarea.value = 'NC1-SOME-CODE';
    replaceBtn.click();
    expect(replaceBtn.textContent).toBe('确认覆盖导入');

    env.clipboardWrites.length = 0;
    diagBtn.click();
    await Promise.resolve();
    expect(replaceBtn.textContent).toBe('覆盖导入');
    expect(replaceBtn.getAttribute('data-confirm-armed')).toBeNull();
    expect(onCopySaveDiagnostic).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe(diagReturn);
    expect(env.clipboardWrites).toEqual([diagReturn]);
    expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);
    expect(statusEl.textContent).toContain('已复制至剪贴板');

    // [Stage 9.2] Clicking import-merge / import-replace / verify-replay while diagnostic text is in
    // textarea shows explicit Chinese guidance without calling callbacks or arming replace!
    const inspectCallsBeforeDiagMisclick = onInspectBackup.mock.calls.length;
    mergeBtn.click();
    expect(onImportBackup).not.toHaveBeenCalled();
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);
    expect(statusEl.textContent).toContain('存档诊断文本');
    expect(statusEl.textContent).toContain('NC1-');

    replaceBtn.click();
    expect(onInspectBackup).toHaveBeenCalledTimes(inspectCallsBeforeDiagMisclick);
    expect(onImportBackup).not.toHaveBeenCalled();
    expect(replaceBtn.getAttribute('data-confirm-armed')).toBeNull();
    expect(statusEl.textContent).toContain('存档诊断文本');

    verifyBtn.click();
    expect(onVerifyReplay).not.toHaveBeenCalled();
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);
    expect(statusEl.textContent).toContain('存档诊断文本');
    expect(statusEl.textContent).toContain('NCR1-');

    // Clipboard reject & missing degrade cleanly to manual select-copy status
    env.setClipboardMode('reject');
    diagBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);
    expect(statusEl.textContent).toContain('手动全选复制');

    env.setClipboardMode('missing');
    diagBtn.click();
    expect(statusEl.hasClass('nc-chronicle-backup-status--ok')).toBe(true);
    expect(statusEl.textContent).toContain('手动全选复制');
    env.setClipboardMode('resolve');

    // Null return & throwing callback fail closed with error tone
    diagReturn = null;
    diagBtn.click();
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);
    expect(statusEl.textContent).toContain('不可用');

    shouldThrow = true;
    diagBtn.click();
    expect(statusEl.hasClass('nc-chronicle-backup-status--error')).toBe(true);
    shouldThrow = false;
    diagReturn = 'Nightcodex 存档诊断 | 活跃档位: 1';

    // Focus shift when focused diagBtn transitions to disabled (preview or isolated)
    const doc = (globalThis as unknown as { document: { activeElement: StubElement | null } }).document;
    doc.activeElement = diagBtn;
    const closeFocusSpy = vi.spyOn(closeBtn, 'focus');
    modal.update(summary, { isPreview: false, canCopySaveDiagnostic: false });
    expect(diagBtn.disabled).toBe(true);
    expect(closeFocusSpy).toHaveBeenCalledTimes(1);

    // [Audit R2 #3] Detached closeBtn (isConnected === false) MUST NOT be focused on disable fallback
    modal.update(summary, { isPreview: false, canCopySaveDiagnostic: true });
    expect(diagBtn.disabled).toBe(false);
    doc.activeElement = diagBtn;
    Object.defineProperty(closeBtn, 'isConnected', { value: false, configurable: true });
    modal.update(summary, { isPreview: false, canCopySaveDiagnostic: false });
    expect(diagBtn.disabled).toBe(true);
    expect(closeFocusSpy).toHaveBeenCalledTimes(1);
    delete (closeBtn as unknown as Record<string, unknown>)['isConnected'];

    const callsBeforeDisabledClick = onCopySaveDiagnostic.mock.calls.length;
    diagBtn.click();
    expect(onCopySaveDiagnostic).toHaveBeenCalledTimes(callsBeforeDisabledClick);

    // Preview mode also locks button
    modal.update(summary, { isPreview: true, canCopySaveDiagnostic: true });
    expect(diagBtn.disabled).toBe(true);

    modal.destroy();
    expect(diagBtn.listenerCount()).toBe(0);
  });

  it('[Stage 11.1] enforces Chronicle NC1 target-slot labeling, legacy byte parity when activeSaveSlotId is omitted, async clipboard slot-change safety, and slot-change disarm guard', async () => {
    const env = installEnv('');
    const summary = summarizeMetaChronicle(null);
    const sampleCode = 'NC1-1234567890abcdef-eyJ2IjoxfQ';
    const sampleCodeLen = sampleCode.length;

    const inspectMap = (code: string) => {
      if (code === 'NC1-DOWNGRADE') {
        return {
          ok: true as const,
          incoming: {
            runsAttempted: 1,
            runsCompleted: 0,
            bestFloor: 2,
            boundSpeciesCount: 3,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 0,
          },
          current: {
            runsAttempted: 8,
            runsCompleted: 5,
            bestFloor: 5,
            boundSpeciesCount: 18,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 2,
          },
          isDowngradeVsCurrent: true,
        };
      }
      return {
        ok: true as const,
        incoming: {
          runsAttempted: 12,
          runsCompleted: 9,
          bestFloor: 5,
          boundSpeciesCount: 24,
          totalSpeciesCount: 84,
          clearedDifficultyCount: 3,
        },
        current: {
          runsAttempted: 8,
          runsCompleted: 5,
          bestFloor: 5,
          boundSpeciesCount: 18,
          totalSpeciesCount: 84,
          clearedDifficultyCount: 2,
        },
        isDowngradeVsCurrent: false,
      };
    };

    // -------------------------------------------------------------------------
    // (a) Legacy mode (activeSaveSlotId === undefined) stays 100% byte-identical
    // -------------------------------------------------------------------------
    const legacyImportSpy = vi.fn((_code: string, mode: 'merge' | 'replace') => ({
      ok: true as const,
      mode,
    }));
    const legacyModal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true as const, code: sampleCode }),
      onInspectBackup: inspectMap,
      onImportBackup: legacyImportSpy,
    });
    legacyModal.open(summary, { isPreview: false });

    const legacyExportBtn = env.root.findOne((el) => el.dataset.action === 'export-backup')!;
    const legacyMergeBtn = env.root.findOne((el) => el.dataset.action === 'import-merge')!;
    const legacyReplaceBtn = env.root.findOne((el) => el.dataset.action === 'import-replace')!;
    const legacyInput = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const legacyStatus = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;

    env.setClipboardMode('resolve');
    legacyExportBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(legacyStatus.textContent).toBe('已生成 NC1 备份码（已复制至剪贴板）');

    env.setClipboardMode('reject');
    legacyExportBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(legacyStatus.textContent).toBe('已生成 NC1 备份码，请手动全选复制');

    env.setClipboardMode('missing');
    legacyExportBtn.click();
    expect(legacyStatus.textContent).toBe('已生成 NC1 备份码，请手动全选复制');
    env.setClipboardMode('resolve');

    legacyInput.value = 'NC1-DOWNGRADE';
    legacyReplaceBtn.click();
    expect(legacyReplaceBtn.textContent).toBe('确认覆盖导入');
    expect(legacyReplaceBtn.title).toBe(
      '再次点击将用上方 NC1 备份码覆盖当前档位（按 Esc 或修改文本取消）',
    );
    expect(legacyReplaceBtn.getAttribute('aria-label')).toBe(
      '再次点击将用上方 NC1 备份码覆盖当前档位（按 Esc 或修改文本取消）',
    );
    expect(legacyStatus.textContent).toContain('将覆盖当前档位');

    legacyMergeBtn.click();
    expect(legacyStatus.textContent).toBe('已合并导入备份码，更高进度与夜行记录已保留。');

    legacyInput.value = 'NC1-UPGRADE';
    legacyReplaceBtn.click();
    expect(legacyStatus.textContent).toContain('将覆盖当前档位');
    legacyReplaceBtn.click();
    expect(legacyStatus.textContent).toBe('已覆盖导入备份码，当前档案已同步完成。');

    legacyModal.destroy();

    // -------------------------------------------------------------------------
    // (b)-(d) Live 3-slot mode: target-slot export, async race safety, 2-step
    // replace confirmation, slot-change disarm + seed reset, and import status
    // -------------------------------------------------------------------------
    const liveImportSpy = vi.fn((_code: string, mode: 'merge' | 'replace') => ({
      ok: true as const,
      mode,
    }));
    const onVerifyReplay = vi.fn(() => ({
      ok: true as const,
      seed: 20261212,
      frameCount: 6,
      peakFloor: 2,
      finalPhase: 'explore',
      finalStateHash: '1122334455667788',
    }));
    const onStartRunWithSeed = vi.fn();
    let exportCode = sampleCode;

    const modal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true as const, code: exportCode }),
      onInspectBackup: inspectMap,
      onImportBackup: liveImportSpy,
      onVerifyReplay,
      onStartRunWithSeed,
    });
    modal.open(summary, {
      isPreview: false,
      activeSaveSlotId: 1,
      activeSlotStorageChars: 1024,
      canStartSeedRun: true,
    });

    const exportBtn = env.root.findOne((el) => el.dataset.action === 'export-backup')!;
    const mergeBtn = env.root.findOne((el) => el.dataset.action === 'import-merge')!;
    const replaceBtn = env.root.findOne((el) => el.dataset.action === 'import-replace')!;
    const verifyBtn = env.root.findOne((el) => el.dataset.action === 'verify-replay')!;
    const seedBtn = env.root.findOne((el) => el.dataset.action === 'start-seed-run')!;
    const inputEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const statusEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;

    // (b1) Live activeSaveSlotId = 1 (档位 2) export with clipboard resolve & manual fallback
    env.setClipboardMode('resolve');
    exportBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.textContent).toBe(
      `已生成 档位 2 NC1 备份码（${sampleCodeLen} 字符，已复制至剪贴板）`,
    );

    env.setClipboardMode('reject');
    exportBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.textContent).toBe(
      `已生成 档位 2 NC1 备份码（${sampleCodeLen} 字符），请手动全选复制`,
    );

    env.setClipboardMode('missing');
    exportBtn.click();
    expect(statusEl.textContent).toBe(
      `已生成 档位 2 NC1 备份码（${sampleCodeLen} 字符），请手动全选复制`,
    );

    // (b2) Deferred async clipboard race: slot changes via update() before clipboard promise settles
    // Stale async sequence / slot label must NEVER corrupt status with wrong slot or stale overwrite!
    const deferred: {
      resolve: (() => void) | null;
      reject: ((err: Error) => void) | null;
    } = { resolve: null, reject: null };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        clipboard: {
          writeText: () =>
            new Promise<void>((resolve, reject) => {
              deferred.resolve = resolve;
              deferred.reject = reject;
            }),
        },
      },
    });
    exportCode = 'NC1-SLOT2-EXPORT-12345678';
    const slot2Len = exportCode.length;
    exportBtn.click();
    expect(statusEl.textContent).toBe(
      `已生成 档位 2 NC1 备份码（${slot2Len} 字符），请手动全选复制`,
    );

    // Switch live slot from 1 (档位 2) -> 2 (档位 3) while clipboard promise is still pending
    modal.update(summary, {
      isPreview: false,
      activeSaveSlotId: 2,
      activeSlotStorageChars: 512,
      canStartSeedRun: true,
    });
    expect(exportBtn.title).toContain('档位 3');
    expect(mergeBtn.title).toContain('档位 3');
    expect(replaceBtn.title).toContain('档位 3');
    deferred.resolve?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.textContent).not.toContain('档位 3');
    expect(statusEl.textContent).not.toContain('已复制至剪贴板');

    // Also test stale rejection after slot change never overwrites fresh status
    exportBtn.click();
    expect(statusEl.textContent).toBe(
      `已生成 档位 3 NC1 备份码（${slot2Len} 字符），请手动全选复制`,
    );
    modal.update(summary, {
      isPreview: false,
      activeSaveSlotId: 1,
      activeSlotStorageChars: 1024,
      canStartSeedRun: true,
    });
    const statusAfterSlotSwitch = statusEl.textContent;
    deferred.reject?.(new Error('StaleSlotReject'));
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.textContent).toBe(statusAfterSlotSwitch);
    env.setClipboardMode('resolve');

    // (c1) Replace 2-step confirmation shows 将覆盖档位 2 for BOTH downgrade & non-downgrade + title/aria-label
    inputEl.value = 'NC1-DOWNGRADE';
    replaceBtn.click();
    expect(liveImportSpy).not.toHaveBeenCalled();
    expect(replaceBtn.textContent).toBe('确认覆盖导入');
    expect(replaceBtn.getAttribute('data-confirm-armed')).toBe('true');
    expect(replaceBtn.title).toBe(
      '再次点击将用上方 NC1 备份码覆盖档位 2（按 Esc 或修改文本取消）',
    );
    expect(replaceBtn.getAttribute('aria-label')).toBe(
      '再次点击将用上方 NC1 备份码覆盖档位 2（按 Esc 或修改文本取消）',
    );
    expect(statusEl.textContent).toContain('低于当前档案');
    expect(statusEl.textContent).toContain('将覆盖档位 2');

    // Disarm via input edit, then check non-downgrade confirmation on 档位 2
    inputEl.value = 'NC1-UPGRADE';
    inputEl.dispatch('input');
    expect(replaceBtn.textContent).toBe('覆盖导入');
    replaceBtn.click();
    expect(replaceBtn.textContent).toBe('确认覆盖导入');
    expect(replaceBtn.getAttribute('data-confirm-armed')).toBe('true');
    expect(replaceBtn.title).toBe(
      '再次点击将用上方 NC1 备份码覆盖档位 2（按 Esc 或修改文本取消）',
    );
    expect(replaceBtn.getAttribute('aria-label')).toBe(
      '再次点击将用上方 NC1 备份码覆盖档位 2（按 Esc 或修改文本取消）',
    );
    expect(statusEl.textContent).toContain('将覆盖档位 2');

    // (c2) Slot-change disarm guard: switching activeSaveSlotId 1 -> 2 immediately disarms replace
    // AND prevents an accidental 2nd click from overwriting the newly active slot!
    modal.update(summary, {
      isPreview: false,
      activeSaveSlotId: 2,
      activeSlotStorageChars: 512,
      canStartSeedRun: true,
    });
    expect(replaceBtn.textContent).toBe('覆盖导入');
    expect(replaceBtn.getAttribute('data-confirm-armed')).toBeNull();
    expect(statusEl.textContent).not.toContain('将覆盖档位 2');

    // Clicking replace now only arms for 档位 3 without committing overwrite
    replaceBtn.click();
    expect(liveImportSpy).not.toHaveBeenCalled();
    expect(replaceBtn.textContent).toBe('确认覆盖导入');
    expect(replaceBtn.title).toBe(
      '再次点击将用上方 NC1 备份码覆盖档位 3（按 Esc 或修改文本取消）',
    );
    expect(statusEl.textContent).toContain('将覆盖档位 3');

    // (c3) Slot-change guard also clears lastVerifiedReplaySeed & hides startSeedRunBtn
    inputEl.value = 'NCR1-VALID-SEED';
    verifyBtn.click();
    expect(seedBtn.hidden).toBe(false);
    expect(seedBtn.disabled).toBe(false);
    seedBtn.focus();
    modal.update(summary, {
      isPreview: false,
      activeSaveSlotId: 1,
      activeSlotStorageChars: 1024,
      canStartSeedRun: true,
    });
    expect(seedBtn.hidden).toBe(true);
    expect(seedBtn.disabled).toBe(true);
    seedBtn.click();
    expect(onStartRunWithSeed).not.toHaveBeenCalled();

    // (d) Merge & Replace completion messages explicitly label target slot (档位 2 & 档位 3)
    inputEl.value = 'NC1-UPGRADE';
    mergeBtn.click();
    expect(statusEl.textContent).toBe('已合并导入备份码至档位 2，更高进度与夜行记录已保留。');

    replaceBtn.click();
    expect(replaceBtn.textContent).toBe('确认覆盖导入');
    replaceBtn.click();
    expect(statusEl.textContent).toBe('已覆盖导入备份码至档位 2，档位 2 档案已同步完成。');
    expect(statusEl.textContent).toContain('已覆盖导入备份码');

    // Switch to 档位 3 and verify merge & replace completion messages label 档位 3
    modal.update(summary, {
      isPreview: false,
      activeSaveSlotId: 2,
      activeSlotStorageChars: 512,
      canStartSeedRun: true,
    });
    mergeBtn.click();
    expect(statusEl.textContent).toBe('已合并导入备份码至档位 3，更高进度与夜行记录已保留。');

    replaceBtn.click();
    expect(replaceBtn.textContent).toBe('确认覆盖导入');
    replaceBtn.click();
    expect(statusEl.textContent).toBe('已覆盖导入备份码至档位 3，档位 3 档案已同步完成。');
    expect(statusEl.textContent).toContain('已覆盖导入备份码');

    modal.destroy();
  });

  it('[Stage 12.1] tolerates chat-wrapped/fenced/quoted/line-wrapped codes in ChronicleModal cross-code misclick detection, diagnostic check, 2-step replace, and verify flow', () => {
    const env = installEnv('');
    const summary = summarizeMetaChronicle(null);
    const cleanBackupCode = 'NC1-1234567890abcdef-eyJ2IjoxfQ';
    const cleanReplayCode = 'NCR1-abcdef0123456789-eyJ2IjoxfQ';

    const onInspectBackup = vi.fn((code: string) => {
      if (code === cleanBackupCode) {
        return {
          ok: true as const,
          incoming: {
            runsAttempted: 4,
            runsCompleted: 2,
            bestFloor: 5,
            boundSpeciesCount: 10,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 1,
          },
          current: {
            runsAttempted: 2,
            runsCompleted: 1,
            bestFloor: 3,
            boundSpeciesCount: 6,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 1,
          },
          isDowngradeVsCurrent: false,
        };
      }
      if (code.length > 262144) {
        return { ok: false as const, reason: 'oversized' as const };
      }
      return { ok: false as const, reason: 'invalid_format' as const };
    });

    const onImportBackup = vi.fn((code: string, mode: 'merge' | 'replace') => {
      if (code === cleanBackupCode) {
        return { ok: true as const, mode };
      }
      if (code.length > 589824) {
        return { ok: false as const, reason: 'oversized' as const };
      }
      return { ok: false as const, reason: 'invalid_format' as const };
    });

    const onVerifyReplay = vi.fn((code: string) => {
      if (code === cleanReplayCode) {
        return {
          ok: true as const,
          seed: 12101,
          frameCount: 8,
          peakFloor: 3,
          finalPhase: 'explore',
          finalStateHash: 'aabbccdd11223344',
        };
      }
      if (code.length > 1024 * 1024) {
        return { ok: false as const, stage: 'decode' as const, reason: 'oversized' };
      }
      return { ok: false as const, stage: 'decode' as const, reason: 'invalid_format' };
    });

    const modal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onInspectBackup,
      onImportBackup,
      onVerifyReplay,
    });
    modal.open(summary, { isPreview: false, activeSaveSlotId: 0, activeSlotStorageChars: 512 });

    const inputEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
    const statusEl = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
    const mergeBtn = env.root.findOne((el) => el.dataset.action === 'import-merge')!;
    const replaceBtn = env.root.findOne((el) => el.dataset.action === 'import-replace')!;
    const verifyBtn = env.root.findOne((el) => el.dataset.action === 'verify-replay')!;

    // 1. Cross-code misclick detection works even when wrapped in backticks, Markdown fences, quotes, or zero-width chars
    inputEl.value = `\`${cleanReplayCode}\``;
    mergeBtn.click();
    expect(onImportBackup).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain('NCR1 回放码');
    expect(statusEl.textContent).toContain('核验回放码');

    inputEl.value = `\`\`\`text\n${cleanReplayCode.slice(0, 12)}\r\n${cleanReplayCode.slice(12)}\n\`\`\``;
    replaceBtn.click();
    expect(onInspectBackup).not.toHaveBeenCalled();
    expect(onImportBackup).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain('NCR1 回放码');

    inputEl.value = `「${cleanBackupCode}」`;
    verifyBtn.click();
    expect(onVerifyReplay).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain('NC1 跨设备备份码');
    expect(statusEl.textContent).toContain('合并导入');

    inputEl.value = `\uFEFF“${cleanBackupCode.slice(0, 8)}\r\n\u200B${cleanBackupCode.slice(8)}”`;
    verifyBtn.click();
    expect(onVerifyReplay).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain('NC1 跨设备备份码');

    // 2. Diagnostic text detection STILL catches spaces before normalization on both Import & Verify
    inputEl.value = 'Nightcodex 存档诊断 | 活跃档位: 1 | 配额状态: 正常';
    mergeBtn.click();
    expect(onImportBackup).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain('存档诊断文本');

    verifyBtn.click();
    expect(onVerifyReplay).not.toHaveBeenCalled();
    expect(statusEl.textContent).toContain('存档诊断文本');

    // 3. Chat-wrapped NC1 passes normalized code cleanly to onInspectBackup + 2-step replace + onImportBackup
    inputEl.value = `\uFEFF\`\`\`text\n${cleanBackupCode.slice(0, 10)}\r\n\u200B${cleanBackupCode.slice(10)}\n\`\`\``;
    replaceBtn.click();
    expect(onInspectBackup).toHaveBeenCalledTimes(1);
    expect(onInspectBackup).toHaveBeenLastCalledWith(cleanBackupCode);
    expect(onImportBackup).not.toHaveBeenCalled();
    expect(replaceBtn.textContent).toBe('确认覆盖导入');
    expect(replaceBtn.getAttribute('data-confirm-armed')).toBe('true');

    // Second click commits replace with exact normalized code
    replaceBtn.click();
    expect(onImportBackup).toHaveBeenCalledTimes(1);
    expect(onImportBackup).toHaveBeenLastCalledWith(cleanBackupCode, 'replace');
    expect(statusEl.textContent).toContain('已覆盖导入备份码至档位 1');

    // Merge import also receives normalized code
    inputEl.value = `“\`${cleanBackupCode.slice(0, 9)} ${cleanBackupCode.slice(9)}\`”`;
    mergeBtn.click();
    expect(onImportBackup).toHaveBeenCalledTimes(2);
    expect(onImportBackup).toHaveBeenLastCalledWith(cleanBackupCode, 'merge');
    expect(statusEl.textContent).toContain('已合并导入备份码至档位 1');

    // 4. Chat-wrapped NCR1 passes normalized code cleanly to onVerifyReplay
    inputEl.value = `「${cleanReplayCode.slice(0, 11)}\r\n\u00AD${cleanReplayCode.slice(11)}」`;
    verifyBtn.click();
    expect(onVerifyReplay).toHaveBeenCalledTimes(1);
    expect(onVerifyReplay).toHaveBeenLastCalledWith(cleanReplayCode);
    expect(statusEl.textContent).toContain('回放核验通过');

    // 5. Oversized pastes (> MAX_BACKUP_CODE_CHARS / > MAX_REPLAY_CODE_CHARS) bypass modal normalization and reach decoder oversized checks directly
    const oversizedPaste = `${'\u200B'.repeat(590_000)}${cleanBackupCode}`;
    inputEl.value = oversizedPaste;
    mergeBtn.click();
    expect(onImportBackup).toHaveBeenCalledTimes(3);
    expect(onImportBackup.mock.calls[2]![0].length).toBeGreaterThan(589824);
    expect(statusEl.textContent).toContain('长度超出上限');

    const oversizedReplayPaste = `${'\u200B'.repeat(1_050_000)}${cleanReplayCode}`;
    inputEl.value = oversizedReplayPaste;
    verifyBtn.click();
    expect(onVerifyReplay).toHaveBeenCalledTimes(2);
    expect(onVerifyReplay.mock.calls[1]![0].length).toBeGreaterThan(1024 * 1024);
    expect(statusEl.textContent).toContain('长度超出上限');

    // 6. Zero-width-only paste is treated as empty without invoking callbacks
    const importsBeforeEmpty = onImportBackup.mock.calls.length;
    const verifiesBeforeEmpty = onVerifyReplay.mock.calls.length;
    inputEl.value = '\uFEFF\u200B\u2060';
    mergeBtn.click();
    expect(onImportBackup).toHaveBeenCalledTimes(importsBeforeEmpty);
    expect(statusEl.textContent).toContain('请先粘贴 NC1');
    verifyBtn.click();
    expect(onVerifyReplay).toHaveBeenCalledTimes(verifiesBeforeEmpty);
    expect(statusEl.textContent).toContain('请先在上方输入框粘贴 NCR1');

    // 7. [Audit #3b & #4] Leading zero-width chars (\u200B / \u2060) before diagnostic text still trigger
    //    diagnostic-text misclick guidance in BOTH import & verify, AND multi-slot tooltips have clean spacing
    const importsBeforeZwDiag = onImportBackup.mock.calls.length;
    const verifiesBeforeZwDiag = onVerifyReplay.mock.calls.length;
    inputEl.value = '\u200B\u2060Nightcodex 存档诊断 | 活跃档位: 1';
    mergeBtn.click();
    expect(onImportBackup).toHaveBeenCalledTimes(importsBeforeZwDiag);
    expect(statusEl.textContent).toContain('存档诊断文本');
    verifyBtn.click();
    expect(onVerifyReplay).toHaveBeenCalledTimes(verifiesBeforeZwDiag);
    expect(statusEl.textContent).toContain('存档诊断文本');

    const exportBtnAudit = env.root.findOne((el) => el.dataset.action === 'export-backup')!;
    const replaceBtnAudit = env.root.findOne((el) => el.dataset.action === 'import-replace')!;
    expect(exportBtnAudit.title).toBe('生成并复制档位 1 的 NC1 跨设备备份码');
    expect(replaceBtnAudit.title).toBe('使用上方 NC1 备份码覆盖档位 1 档案');

    modal.destroy();
  });

  it('[Stage 14.1] SettlementOverlay surfaces truthful save-state warnings and non-default slot 2/3 archive attribution while keeping slot 1 and preview byte-identical', () => {
    const env = installEnv('');
    const overlay = mountSettlementOverlay(env.root as unknown as HTMLElement, {
      onRestartRun: () => {},
      onReturnToBaseCamp: () => {},
    });
    const victoryView = makeSettlementView();
    const defeatView: SettlementView = { ...victoryView, outcome: 'defeat', floorReached: 3 };
    const codexView = makeCodexView();

    // 1. Default / Slot 0 stays 100% legacy byte-identical
    overlay.update(victoryView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 0,
      settlementSaveState: 'saved',
    });
    const badgeEl = env.root.findOne((el) => el.hasClass('nc-settlement-badge'))!;
    const subtitleEl = env.root.findOne((el) => el.hasClass('nc-settlement-subtitle'))!;
    expect(badgeEl.textContent).toBe('◆ 凯旋归夜');
    expect(subtitleEl.textContent).toBe('所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。');

    // 2. Slot 2 live saved victory & defeat show explicit 档位 2 attribution
    overlay.update(victoryView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 1,
      settlementSaveState: 'saved',
    });
    expect(badgeEl.textContent).toBe('◆ 凯旋归夜 · 档位 2');
    expect(subtitleEl.textContent).toBe(
      '所有兽谱收录与全局共鸣已永久刻录至档位 2，可继续下潜补齐余下异兽。',
    );

    overlay.update(defeatView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 2,
      settlementSaveState: 'saved',
    });
    expect(badgeEl.textContent).toBe('夜行止步 · 档位 3');
    expect(subtitleEl.textContent).toBe(
      '你的兽谱收录与全局共鸣已永久保留至档位 3——下一夜开局即继承全部共鸣加成。',
    );

    // 3. write_failed NEVER falsely claims permanent save AND NEVER points to unreachable HUD corner;
    //    renders real in-modal retry-save button when onRetrySave is provided!
    const retrySpy = vi.fn();
    const retryOverlay = mountSettlementOverlay(env.root as unknown as HTMLElement, {
      onRestartRun: () => {},
      onReturnToBaseCamp: () => {},
      onRetrySave: retrySpy,
    });
    retryOverlay.update(victoryView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 1,
      settlementSaveState: 'write_failed',
    });
    const retryButtons = env.root.findAll((el) => el.dataset.action === 'retry-save');
    expect(retryButtons).toHaveLength(2); // overlay (hidden) + retryOverlay (visible)
    const activeRetryBtn = retryButtons[1]!;
    expect(activeRetryBtn.hidden).toBe(false);
    expect(activeRetryBtn.disabled).toBe(false);
    expect(activeRetryBtn.textContent).toBe('重试保存进度');
    const retrySubtitles = env.root.findAll((el) => el.hasClass('nc-settlement-subtitle'));
    const activeRetrySubtitle = retrySubtitles[1]!;
    expect(activeRetrySubtitle.textContent).toContain('▲ 本地存储写入受限（档位 2）');
    expect(activeRetrySubtitle.textContent).toContain('重试保存进度');
    expect(activeRetrySubtitle.textContent).not.toContain('左上角保存胶囊');
    expect(activeRetrySubtitle.textContent).not.toContain('已永久刻录');
    activeRetryBtn.click();
    expect(retrySpy).toHaveBeenCalledTimes(1);

    // Transitioning to saved immediately hides retry-save button
    retryOverlay.update(victoryView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 1,
      settlementSaveState: 'saved',
    });
    expect(activeRetryBtn.hidden).toBe(true);
    retryOverlay.destroy();

    // Without onRetrySave handler, write_failed still gives truthful reachable guidance (no occluded HUD pointer)
    overlay.update(victoryView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 1,
      settlementSaveState: 'write_failed',
    });
    expect(badgeEl.textContent).toBe('◆ 凯旋归夜 · 档位 2');
    expect(subtitleEl.textContent).toContain('▲ 本地存储写入受限（档位 2）');
    expect(subtitleEl.textContent).toContain('暂勿直接刷新页面');
    expect(subtitleEl.textContent).not.toContain('左上角保存胶囊');
    expect(subtitleEl.textContent).not.toContain('已永久刻录');

    // 4. meta_protected warns honestly that local codex was protected
    overlay.update(victoryView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 0,
      settlementSaveState: 'meta_protected',
    });
    expect(badgeEl.textContent).toBe('◆ 凯旋归夜');
    expect(subtitleEl.textContent).toContain('▲ 原兽谱槽已保护');
    expect(subtitleEl.textContent).not.toContain('已永久刻录');

    // 5. isolated (?seed=/?fresh=1) omits slot badge and states clearly no local save overwrite
    overlay.update(victoryView, codexView, false, {
      reducedMotion: true,
      activeSaveSlotId: 2,
      settlementSaveState: 'isolated',
    });
    expect(badgeEl.textContent).toBe('◆ 凯旋归夜');
    expect(subtitleEl.textContent).toContain('隔离试玩模式');
    expect(subtitleEl.textContent).toContain('不会覆写本地存档');

    // 6. Preview mode suppresses slot badge & live save-state warnings cleanly
    overlay.update(victoryView, codexView, true, {
      reducedMotion: true,
      activeSaveSlotId: 1,
      settlementSaveState: 'write_failed',
    });
    expect(badgeEl.textContent).toBe('◆ 凯旋归夜');
    expect(subtitleEl.textContent).toBe('所有兽谱收录与全局共鸣已永久刻录，可继续下潜补齐余下异兽。');

    overlay.destroy();

    // 7. ExploreScene live wiring: ?seed= isolated terminal state surfaces isolated subtitle (never false permanent-save claim)
    {
      const isoEnv = installEnv('?seed=14101');
      const scene = new ExploreScene();
      scene.create();
      try {
        const priv = scene as unknown as {
          runState: RunState | null;
          refreshViewModel: () => void;
        };
        expect(priv.runState).not.toBeNull();
        priv.runState = { ...priv.runState!, phase: 'victory' };
        priv.refreshViewModel();
        const liveSubtitle = isoEnv.root.findOne((el) => el.hasClass('nc-settlement-subtitle'))!;
        const liveBadge = isoEnv.root.findOne((el) => el.hasClass('nc-settlement-badge'))!;
        expect(liveBadge.textContent).toBe('◆ 凯旋归夜');
        expect(liveSubtitle.textContent).toContain('隔离试玩模式');
        expect(liveSubtitle.textContent).toContain('不会覆写本地存档');
      } finally {
        scene.dispose();
        isoEnv.restore();
        activeEnv = null;
      }
    }
  });

  it('[Stage 16.2] ChronicleModal renders explicit downgradeReasons breakdown on equal-count set-difference replace-import warnings while preserving legacy fallback', () => {
    const env = installEnv();
    const onImportSpy = vi.fn((_code: string, mode: 'merge' | 'replace') => ({
      ok: true as const,
      mode,
    }));
    const onInspectSpy = vi.fn((code: string) => {
      if (code === 'NC1-SETDIFF') {
        return {
          ok: true as const,
          incoming: {
            runsAttempted: 3,
            runsCompleted: 1,
            bestFloor: 5,
            boundSpeciesCount: 6,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 1,
          },
          current: {
            runsAttempted: 3,
            runsCompleted: 2,
            bestFloor: 5,
            boundSpeciesCount: 6,
            totalSpeciesCount: 84,
            clearedDifficultyCount: 1,
          },
          isDowngradeVsCurrent: true,
          downgradeReasons: [
            'unlocked_relics',
            'codex_affixes',
            'runs_completed',
            'unlocked_relics', // duplicate -> deduped
            'unknown_future_reason', // ignored cleanly
          ],
        };
      }
      return {
        ok: true as const,
        incoming: {
          runsAttempted: 1,
          runsCompleted: 0,
          bestFloor: 2,
          boundSpeciesCount: 2,
          totalSpeciesCount: 84,
          clearedDifficultyCount: 0,
        },
        current: {
          runsAttempted: 4,
          runsCompleted: 2,
          bestFloor: 5,
          boundSpeciesCount: 9,
          totalSpeciesCount: 84,
          clearedDifficultyCount: 1,
        },
        isDowngradeVsCurrent: true,
      };
    });
    const modal = mountChronicleModal(env.root as unknown as HTMLElement, {
      onInspectBackup: onInspectSpy,
      onImportBackup: onImportSpy,
    });
    try {
      const summary = summarizeMetaChronicle(null);
      modal.open(summary, { isPreview: false, activeSaveSlotId: 1 });
      const input = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-input'))!;
      const status = env.root.findOne((el) => el.hasClass('nc-chronicle-backup-status'))!;
      const replaceBtn = env.root.findOne((el) => el.dataset.action === 'import-replace')!;

      // 1. Set-difference / hidden-dimension downgrade clearly lists affected dimensions
      input.value = 'NC1-SETDIFF';
      replaceBtn.click();
      expect(onImportSpy).not.toHaveBeenCalled();
      expect(replaceBtn.getAttribute('data-confirm-armed')).toBe('true');
      expect(status.textContent).toContain('将回退：已解遗物、词条收录、通关次数');
      expect(status.textContent).toContain('档位 2');
      expect(status.textContent).not.toContain('unknown_future_reason');
      // Dedup check: 已解遗物 appears exactly once
      expect(status.textContent.split('已解遗物').length - 1).toBe(1);

      // 2. Legacy callback omitting downgradeReasons stays cleanly formatted without empty "将回退："
      input.value = 'NC1-LEGACY-DOWNGRADE';
      input.dispatch('input');
      replaceBtn.click();
      expect(status.textContent).toContain('低于当前档案');
      expect(status.textContent).not.toContain('将回退：');
    } finally {
      modal.destroy();
      env.restore();
      activeEnv = null;
    }
  });

  it('contains zero originality redline terms, zero #fff/#ffffff, and zero window.confirm or Math.random in Stage 5.3B files', () => {
    const forbidden = [
      String.fromCharCode(0x70, 0x6f, 0x6b, 0x65, 0x6d, 0x6f, 0x6e),
      String.fromCharCode(0x70, 0x6f, 0x6b, 0xe9, 0x6d, 0x6f, 0x6e),
      String.fromCharCode(0x70, 0x6f, 0x6b, 0x65),
      String.fromCharCode(0x70, 0x6f, 0x63, 0x6b, 0x65, 0x74, 0x20, 0x6d, 0x6f, 0x6e, 0x73, 0x74, 0x65, 0x72),
      String.fromCharCode(0x7cbe, 0x7075),
      String.fromCharCode(0x91ce, 0x517d),
      String.fromCharCode(0x6536, 0x670d),
      String.fromCharCode(0x9a6f, 0x517d),
      String.fromCharCode(0x6355, 0x517d),
      String.fromCharCode(0x6355, 0x83b7),
      String.fromCharCode(0x6355, 0x6349),
      String.fromCharCode(0x6293, 0x6355),
      String.fromCharCode(0x56fe, 0x9274),
      String.fromCharCode(0x9053, 0x9986),
      String.fromCharCode(0x8bad, 0x7ec3, 0x5bb6),
      String.fromCharCode(0x8bad, 0x7ec3, 0x5e08),
      String.fromCharCode(0x5b9d, 0x53ef, 0x68a6),
      String.fromCharCode(0x53e3, 0x888b, 0x5996, 0x602a),
    ];

    for (const rel of [
      'src/ui/chronicleModal.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/styles.css',
      'tests/save-replay-ui.test.ts',
    ]) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
      const lower = content.toLowerCase();
      for (const word of forbidden) {
        expect(lower, `Forbidden term in ${rel}`).not.toContain(word);
      }
      if (rel !== 'tests/save-replay-ui.test.ts') {
        expect(content, `window.confirm in ${rel}`).not.toContain('window.confirm');
        expect(content, `Math.random in ${rel}`).not.toContain('Math.random');
        if (rel === 'src/ui/styles.css') {
          expect(content, '#fff in styles.css').not.toMatch(/#(?:fff|ffffff)\b/i);
        }
      }
    }
  });
});
