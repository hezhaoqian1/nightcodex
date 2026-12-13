import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel, UnitView } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}

class FakeElement {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public title = '';
  public type = '';
  public value = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public readonly attrs = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  private readonly docRef: { activeElement: unknown; body: FakeElement };

  constructor(tag: string, docRef: { activeElement: unknown; body: FakeElement }) {
    this.tagName = tag.toUpperCase();
    this.docRef = docRef;
    if (this.tagName === 'BUTTON' || this.tagName === 'INPUT') {
      this.tabIndex = 0;
    }
  }

  public get parentNode(): FakeElement | null {
    return this.parentElement;
  }

  public get classList() {
    const self = this;
    return {
      add(...tokens: string[]) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) if (t) set.add(t);
        self.className = Array.from(set).join(' ');
      },
      remove(...tokens: string[]) {
        const drop = new Set(tokens);
        self.className = self.className
          .split(/\s+/)
          .filter((t) => t && !drop.has(t))
          .join(' ');
      },
      toggle(token: string, force?: boolean) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        const next = force !== undefined ? force : !set.has(token);
        if (next) set.add(token);
        else set.delete(token);
        self.className = Array.from(set).join(' ');
        return next;
      },
      contains(token: string) {
        return self.className.split(/\s+/).includes(token);
      },
    };
  }

  public getContext(): null {
    return null;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this.className = value;
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) if (c.contains(target)) return true;
    return false;
  }

  public focus(): void {
    this.docRef.activeElement = this;
  }

  public blur(): void {
    if (this.docRef.activeElement === this) {
      this.docRef.activeElement = this.docRef.body;
    }
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }
}

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;

function installDom() {
  const docRef: { activeElement: unknown; body: FakeElement } = {
    activeElement: null,
    body: null as unknown as FakeElement,
  };
  const docBody = new FakeElement('body', docRef);
  docRef.body = docBody;
  docRef.activeElement = docBody;
  const host = new FakeElement('div', docRef);
  docBody.appendChild(host);

  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];

  const docObj = {
    body: docBody,
    documentElement: docBody,
    get activeElement() {
      return docRef.activeElement;
    },
    set activeElement(v: unknown) {
      docRef.activeElement = v;
    },
    createElement: (tag: string) => new FakeElement(tag, docRef),
    querySelectorAll: () => [],
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      docListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = docListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      winListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = winListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  };

  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });

  const dispatchWindowKeyDown = (key: string) => {
    let defaultPrevented = false;
    let propagationStopped = false;
    const ev = {
      type: 'keydown',
      key,
      code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key,
      target: docRef.activeElement ?? docBody,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
    };
    for (const l of [...winListeners]) {
      if (l.type === 'keydown') {
        l.listener(ev);
        if (propagationStopped) break;
      }
    }
    return { defaultPrevented, propagationStopped };
  };

  return { host, docBody, docObj, dispatchWindowKeyDown };
}

afterEach(() => {
  if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true });
  if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true, writable: true });
});

function makeSnipeBattleVm(opts?: {
  readonly hasExplicitTarget?: boolean;
  readonly backSnipeCastable?: boolean;
  readonly backSnipeCooldown?: number;
  readonly back1Hp?: number;
  readonly back1Name?: string;
  readonly selectedTargetInstanceId?: string;
  readonly selectedTargetName?: string;
  readonly selectedTargetRow?: 'front' | 'back';
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseFoe = base.battle!.foes[0]!;
  const foe0: UnitView = {
    ...baseFoe,
    instanceId: 'foe_front',
    name: '玄甲前兽',
    row: 'front',
    hp: 100,
    maxHp: 120,
    isBoss: false,
  };
  const foe1: UnitView = {
    ...baseFoe,
    instanceId: 'foe_back_1',
    name: opts?.back1Name ?? '裂雾蚀兽',
    row: 'back',
    hp: opts?.back1Hp ?? 85,
    maxHp: 90,
    isBoss: false,
  };
  const foe2: UnitView = {
    ...baseFoe,
    instanceId: 'foe_back_2',
    name: '孤灯哨兽',
    row: 'back',
    hp: 75,
    maxHp: 85,
    isBoss: false,
  };
  const targetName = opts?.selectedTargetName ?? foe0.name;
  const targetRow = opts?.selectedTargetRow ?? foe0.row;
  const targetInstanceId = opts?.selectedTargetInstanceId ?? foe0.instanceId;
  const baseSkill = base.battle!.activeSkills![0]!;
  return {
    ...base,
    battle: {
      ...base.battle!,
      hasExplicitTarget: opts?.hasExplicitTarget ?? false,
      selectedTargetName: targetName,
      selectedTargetRow: targetRow,
      foes: [foe0, foe1, foe2],
      binding: {
        ...base.battle!.binding!,
        targetInstanceId,
        targetName,
      },
      activeSkills: [
        {
          ...baseSkill,
          skillIndex: 0,
          name: '穿云断响',
          keyHint: 'J',
          rowTarget: 'back',
          castable: opts?.backSnipeCastable ?? true,
          cooldownRemaining: opts?.backSnipeCooldown ?? 0,
          blockedReason: (opts?.backSnipeCastable ?? true) ? undefined : '冷却中',
        },
      ],
    },
  };
}

describe('R125-Play-3 + R126-Play-2: [T] named back-snipe cue, ←/→ discovery & bottom [Tab] ◇/◎ symbol unity', () => {
  it('1. [R125-Play-3] names the exact back-row snipe target in [T] unlocked switch hint, advertises ←/→, and invalidates when the back target falls or locks', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: false }));
      env.dispatchWindowKeyDown('t');

      const targetPop = env.host.findByClass('nc-target-popover')!;
      const hintEl = targetPop.findByClass('nc-target-pop-switch-hint')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const frontTab = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'))[0]!;

      // Unlocked front inspection: names exact back-row target + preserves 首按 [Tab] 锁前排 + advertises ←/→
      expect(hintEl.classList.contains('nc-target-pop-switch-hint--snipe')).toBe(true);
      expect(hintEl.textContent).toContain('越排→后排「裂雾蚀兽」');
      expect(hintEl.textContent).toContain('首按 [Tab] 锁前排');
      expect(hintEl.textContent).toContain('←/→');
      expect(frontTab.title).toContain('后排「裂雾蚀兽」');

      // Inspecting back foe 2 via ArrowLeft while still unlocked keeps naming back-snipe target and ◇玄甲前兽
      env.dispatchWindowKeyDown('ArrowLeft');
      expect(hintEl.classList.contains('nc-target-pop-switch-hint--preview')).toBe(true);
      expect(hintEl.textContent).toContain('越排→后排「裂雾蚀兽」');
      expect(hintEl.textContent).toContain('◇玄甲前兽');

      // Return to front and KO back1 (hp=0) -> buildTargetPopoverKey MUST invalidate and name 孤灯哨兽!
      env.dispatchWindowKeyDown('Home');
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: false, back1Hp: 0 }));
      expect(hintEl.textContent).toContain('越排→后排「孤灯哨兽」');
      expect(hintEl.textContent).not.toContain('裂雾蚀兽');

      // First [Tab] lock (hasExplicitTarget: true) -> transitions cleanly to locked hint with ←/→ discovery
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: true, back1Hp: 0 }));
      expect(hintEl.classList.contains('nc-target-pop-switch-hint--locked')).toBe(true);
      expect(hintEl.textContent).not.toContain('首按 [Tab] 锁前排');
      expect(hintEl.textContent).toContain('←/→');

      // Non-snipe locked state -> also advertises ←/→
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: false, backSnipeCastable: false, back1Hp: 0 }));
      expect(hintEl.textContent).toContain('←/→');
      expect(hintEl.textContent).not.toContain('越排→后排');
    } finally {
      hud.destroy();
    }
  });

  it('2. [R126-Play-2] aligns bottom [Tab] button symbol (◇ vs ◎) in lockstep with [T] tabs across unlocked back-snipe, explicit lock, cooldown, back target KO, and back-row selection', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      // A. Unlocked default front + castable back-snipe -> BOTH [T] front tab and bottom [Tab] show ◇
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: false }));
      env.dispatchWindowKeyDown('t');
      const targetBtn = env.host.findByClass('nc-battle-action-btn--target')!;
      const tabsWrap = env.host.findByClass('nc-target-pop-tabs')!;
      const getFrontTab = () => tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'))[0]!;

      expect(getFrontTab().textContent).toBe('◇ 前·玄甲前兽');
      expect(targetBtn.textContent).toBe('[Tab] ◇玄甲前兽·前');
      expect(targetBtn.title).toContain('越排技默认击后排「裂雾蚀兽」');
      expect(targetBtn.title).toContain('单攻受 60%');
      expect(targetBtn.title).toContain('群攻受 85%');
      expect(targetBtn.title).toContain('越排技受 100%');

      // B. Back target 1 falls (hp=0) -> targetBtn title refreshes to name living back2 (孤灯哨兽) while staying ◇
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: false, back1Hp: 0 }));
      expect(targetBtn.textContent).toBe('[Tab] ◇玄甲前兽·前');
      expect(targetBtn.title).toContain('越排技默认击后排「孤灯哨兽」');

      // C. First [Tab] explicit lock -> BOTH flip in lockstep from ◇ to ◎
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: true, back1Hp: 0 }));
      expect(getFrontTab().textContent).toBe('◎ 前·玄甲前兽');
      expect(targetBtn.textContent).toBe('[Tab] ◎玄甲前兽·前');

      // D. Unlocked front but back-snipe on cooldown -> BOTH show ◎ (effectively locked on front)
      hud.update(makeSnipeBattleVm({ hasExplicitTarget: false, backSnipeCooldown: 1 }));
      expect(getFrontTab().textContent).toBe('◎ 前·玄甲前兽');
      expect(targetBtn.textContent).toBe('[Tab] ◎玄甲前兽·前');

      // E. Back-row enemy targeted -> shows ◎ with ·后
      hud.update(
        makeSnipeBattleVm({
          hasExplicitTarget: true,
          selectedTargetInstanceId: 'foe_back_1',
          selectedTargetName: '裂雾蚀兽',
          selectedTargetRow: 'back',
        }),
      );
      expect(targetBtn.textContent).toBe('[Tab] ◎裂雾蚀兽·后');
    } finally {
      hud.destroy();
    }
  });
});
