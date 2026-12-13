import { afterEach, describe, expect, it, vi } from 'vitest';
import { isVisibleConnectedEditable, hasHigherVisibleDialog } from '../src/ui/dialogLayering';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

interface FakeListener {
  readonly type: string;
  readonly listener: (event: unknown) => void;
}

class FakeElement {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public title = '';
  public hidden: boolean | string = false;
  public disabled = false;
  public tabIndex = 0;
  public id = '';
  public type = '';
  public isConnected = true;
  public isContentEditable = false;
  public parentElement: FakeElement | null = null;
  public parentNode: FakeElement | null = null;
  public children: FakeElement[] = [];
  public readonly style: Record<string, string> = {};
  public dataset: Record<string, string> | undefined = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: FakeListener[] = [];
  public simulatedComputedDisplay = '';
  public simulatedComputedVisibility = '';
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public width = 0;
  public height = 0;
  public value = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get classList() {
    const self = this;
    return {
      contains(token: string): boolean {
        return self.className.split(/\s+/).filter(Boolean).includes(token);
      },
      add(...tokens: string[]): void {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) {
          if (t) set.add(t);
        }
        self.className = Array.from(set).join(' ');
      },
      remove(...tokens: string[]): void {
        const drop = new Set(tokens);
        self.className = self.className
          .split(/\s+/)
          .filter((t) => t && !drop.has(t))
          .join(' ');
      },
      toggle(token: string, force?: boolean): boolean {
        const has = this.contains(token);
        const next = force !== undefined ? force : !has;
        if (next) this.add(token);
        else this.remove(token);
        return next;
      },
    };
  }

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentElement) {
      child.parentElement.removeChild(child);
    }
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
    }
    return child;
  }

  public remove(): void {
    this.parentElement?.removeChild(this);
    this.isConnected = false;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    if (Array.isArray(this.children)) {
      for (const c of this.children) {
        c.parentElement = null;
        c.parentNode = null;
      }
      this.children = [];
      for (const n of nodes) {
        this.appendChild(n);
      }
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'hidden') this.hidden = true;
  }

  public getAttribute(name: string): string | null {
    if (name === 'hidden' && this.hidden) return '';
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'hidden') this.hidden = false;
  }

  public contains(other: unknown): boolean {
    let cur = other as FakeElement | null | undefined;
    while (cur != null) {
      if (cur === this) return true;
      cur = cur.parentElement ?? cur.parentNode;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[hidden]' && (cur.hidden === true || cur.attributes.has('hidden'))) {
        return cur;
      }
      if (selector === '[role="dialog"]' && cur.attributes.get('role') === 'dialog') {
        return cur;
      }
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (selector === '[role="dialog"]' && child.attributes.get('role') === 'dialog') {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, extra: Record<string, unknown> = {}): { defaultPrevented: boolean; propagationStopped: boolean } {
    let defaultPrevented = false;
    let propagationStopped = false;
    const ev = {
      type,
      target: this,
      currentTarget: this,
      relatedTarget: null,
      detail: 0,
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
      ...extra,
    };
    let cur: FakeElement | null = this;
    while (cur !== null && !propagationStopped) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentElement;
    }
    return { defaultPrevented, propagationStopped };
  }

  public click(): void {
    this.dispatch('click', { detail: 1 });
  }

  public blur(): void {}
  public focus(): void {}
  public getContext(): null {
    return null;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 };
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

const origGlobals = new Map<string, PropertyDescriptor | undefined>();

function saveGlobal(key: string): void {
  if (!origGlobals.has(key)) {
    origGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
}

function setGlobal(key: string, val: unknown): void {
  saveGlobal(key);
  Object.defineProperty(globalThis, key, {
    value: val,
    writable: true,
    configurable: true,
  });
}

function restoreGlobals(): void {
  for (const [key, desc] of origGlobals.entries()) {
    if (desc === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, desc);
    }
  }
  origGlobals.clear();
}

function installDom(opts?: { omitDataset?: boolean; omitChildren?: boolean }) {
  const docBody = new FakeElement('body');
  const host = new FakeElement('div');
  docBody.appendChild(host);
  const winListeners: FakeListener[] = [];
  const docListeners: FakeListener[] = [];

  const createEl = (tag: string): FakeElement => {
    const el = new FakeElement(tag);
    if (opts?.omitDataset) {
      el.dataset = undefined;
    }
    if (opts?.omitChildren) {
      Object.defineProperty(el, 'children', {
        value: undefined,
        writable: true,
        configurable: true,
      });
      el.appendChild = (child: FakeElement) => {
        child.parentElement = el;
        child.parentNode = el;
        return child;
      };
      el.replaceChildren = () => {};
    }
    return el;
  };

  const docObj = {
    body: docBody,
    activeElement: null as unknown,
    createElement: createEl,
    querySelectorAll(sel: string) {
      return docBody.querySelectorAll(sel);
    },
    addEventListener(type: string, listener: (e: unknown) => void) {
      docListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (e: unknown) => void) {
      const idx = docListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (e: unknown) => void) {
      winListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (e: unknown) => void) {
      const idx = winListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle(el: unknown) {
      const fe = el as FakeElement | null;
      return {
        display: fe?.simulatedComputedDisplay || fe?.style?.display || 'block',
        visibility: fe?.simulatedComputedVisibility || fe?.style?.visibility || 'visible',
      };
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      return globalThis.setTimeout(() => cb(16), 0);
    },
    cancelAnimationFrame(id: number) {
      globalThis.clearTimeout(id);
    },
  };

  setGlobal('document', docObj);
  setGlobal('window', winObj);

  const dispatchWindowKeyDown = (key: string, extra: Record<string, unknown> = {}) => {
    let defaultPrevented = false;
    let immediateStopped = false;
    const ev = {
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      target: docBody,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {
        immediateStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
      ...extra,
    };
    for (const l of [...winListeners]) {
      if (l.type === 'keydown') {
        l.listener(ev);
        if (immediateStopped) break;
      }
    }
    return { defaultPrevented, immediateStopped };
  };

  return { docBody, host, docObj, winObj, createEl, dispatchWindowKeyDown };
}

function makeBattleVm(): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const f0 = base.battle!.foes[0]!;
  const f1 = {
    ...f0,
    instanceId: 'foe_back_1',
    name: '裂雾蚀兽',
    row: 'back' as const,
    hp: 30,
    maxHp: 40,
  };
  return {
    ...base,
    battle: {
      ...base.battle!,
      hasExplicitTarget: false,
      foes: [{ ...f0, row: 'front' as const }, f1],
      activeSkills: [
        {
          id: 'sk_snipe',
          skillIndex: 0,
          keyHint: 'J',
          name: '越排箭',
          rowTarget: 'back',
          castable: true,
          description: '直击后排',
        },
      ],
    },
  };
}

afterEach(() => {
  restoreGlobals();
});

describe('RedTeam 15e69491 4-Commit Quality Audit Closures (P1-1..P1-3, P2-1..P2-3)', () => {
  it('[P1-1 / R122-Play-1] omits ◎ and --locked on front tab when hasBackSnipe && !explicitLock and updates preview hint cleanly until 1st [Tab]', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const vm = makeBattleVm();
      hud.update(vm);
      env.dispatchWindowKeyDown('t');
      const targetPop = env.host.findByClass('nc-target-popover')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const hintEl = targetPop.findByClass('nc-target-pop-switch-hint')!;

      const tabs = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabs).toHaveLength(2);
      // Before 1st [Tab] with back-snipe skill: front tab MUST NOT carry ◎ or --locked
      expect(tabs[0]!.textContent).not.toContain('◎');
      expect(tabs[0]!.classList.contains('nc-target-pop-tab--locked')).toBe(false);

      // Clicking back-row tab while !explicitLock must NOT falsely claim 当前锁定 ◎
      tabs[1]!.click();
      expect(hintEl.textContent).not.toContain('当前锁定 ◎');
      expect(hintEl.textContent).toContain('首按 [Tab] 锁前排');

      // After 1st [Tab] (hasExplicitTarget: true): front tab lights up with ◎ and --locked
      hud.update({ ...vm, battle: { ...vm.battle!, hasExplicitTarget: true } });
      const tabsLocked = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabsLocked[0]!.textContent).toContain('◎');
      expect(tabsLocked[0]!.classList.contains('nc-target-pop-tab--locked')).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[P1-2 / R122-6 + siblings] survives minimal DOM stubs lacking .dataset or .children across [T]/[H]/destroy() and hostile onTargetPopTabsClick getters', () => {
    // 1. Dataset-less elements created after mountHud: [T] multi-foe tabs & [H] log drawer must not crash,
    //    and clicking a tab still works via data-target-key attr fallback!
    const envNoDataset = installDom();
    const hud1 = mountHud(envNoDataset.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    const origCreateEl = envNoDataset.docObj.createElement;
    try {
      const vm = makeBattleVm();
      expect(() => hud1.update(vm)).not.toThrow();
      envNoDataset.docObj.createElement = (tag: string) => {
        const el = origCreateEl(tag);
        el.dataset = undefined;
        return el;
      };
      expect(() => envNoDataset.dispatchWindowKeyDown('t')).not.toThrow();
      const targetPop = envNoDataset.host.findByClass('nc-target-popover')!;
      expect(targetPop.hidden).toBe(false);
      const tabs = targetPop.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabs).toHaveLength(2);
      expect(tabs[1]!.getAttribute('data-target-key')).toBe('foe_back_1');
      expect(() => tabs[1]!.click()).not.toThrow();
      expect(targetPop.findByClass('nc-target-pop-title')!.textContent).toBe('裂雾蚀兽');

      // [H] drawer group creation also succeeds without .dataset & writes data-turn attr
      expect(() => envNoDataset.dispatchWindowKeyDown('h')).not.toThrow();
      const logGroup = envNoDataset.host.findByClass('nc-battle-log-group');
      expect(logGroup).not.toBeNull();
      expect(logGroup!.getAttribute('data-turn')).toBe(String(vm.battle!.turn));
    } finally {
      expect(() => hud1.destroy()).not.toThrow();
    }
    restoreGlobals();

    // 2. Children-less stubs on targetPopTabs/targetPopClan/targetPopAffixes/targetPopBoss/battleLogBody:
    //    [T] open -> single-foe update -> close -> [H] open -> destroy() must NOT crash!
    const envNoChildren = installDom();
    const hud2 = mountHud(envNoChildren.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    const targetPop2 = envNoChildren.host.findByClass('nc-target-popover')!;
    const tabsWrap2 = targetPop2.findByClass('nc-target-pop-tabs')!;
    const clanWrap2 = targetPop2.findByClass('nc-target-pop-clan')!;
    const affixWrap2 = targetPop2.findByClass('nc-target-pop-affixes')!;
    const bossWrap2 = targetPop2.findByClass('nc-target-pop-boss')!;
    const logBody2 = envNoChildren.host.findByClass('nc-battle-log-body')!;
    const dropChildrenProp = (el: unknown): void => {
      Object.defineProperty(el, 'children', {
        get() {
          return undefined;
        },
        set() {
          // ignore
        },
        configurable: true,
      });
    };
    const vm2 = makeBattleVm();
    hud2.update(vm2);
    envNoChildren.dispatchWindowKeyDown('t');
    dropChildrenProp(tabsWrap2);
    dropChildrenProp(clanWrap2);
    dropChildrenProp(affixWrap2);
    dropChildrenProp(bossWrap2);
    // Switch to single-foe battle (hits L6085, L6329, L6369, L6444!)
    expect(() =>
      hud2.update({
        ...vm2,
        battle: { ...vm2.battle!, foes: [vm2.battle!.foes[0]!] },
      }),
    ).not.toThrow();
    // Close target popover (hits L5861!)
    expect(() => envNoChildren.dispatchWindowKeyDown('Escape')).not.toThrow();
    // Open battle log drawer, drop battleLogBody.children, then destroy() (hits L6747 + L13006!)
    envNoChildren.dispatchWindowKeyDown('h');
    dropChildrenProp(logBody2);
    expect(() => hud2.destroy()).not.toThrow();
    restoreGlobals();

    // 3. Hostile getters on tabBtn.dataset & targetPopTabs.children inside onTargetPopTabsClick
    const envHostile = installDom();
    const hud3 = mountHud(envHostile.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      hud3.update(makeBattleVm());
      envHostile.dispatchWindowKeyDown('t');
      const tabsWrap = envHostile.host.findByClass('nc-target-pop-tabs')!;
      const tabs = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      Object.defineProperty(tabs[1]!, 'dataset', {
        get() {
          throw new Error('hostile dataset getter');
        },
        configurable: true,
      });
      // Simulate keyboard activation with focus inside tabs so shouldRestoreTabFocus=true hits targetPopTabs.children!
      envHostile.docObj.activeElement = tabs[1]!;
      const origChildren = tabsWrap.children;
      tabsWrap.replaceChildren = () => {
        // Real DOM replaceChildren mutates internal child slots without invoking an overridden .children getter
      };
      let throwChildren = false;
      Object.defineProperty(tabsWrap, 'children', {
        get() {
          if (throwChildren) {
            throw new Error('hostile children getter');
          }
          return origChildren;
        },
        set() {
          // ignore
        },
        configurable: true,
      });
      throwChildren = true;
      expect(() => tabs[1]!.dispatch('click', { detail: 0 })).not.toThrow();
    } finally {
      hud3.destroy();
    }
  });

  it('[P1-3] survives document === null in hasVisibleBlockingModal, does not deadlock [T]/[H]/Esc/pin on CSS-hidden dialogs, and detects Text-node activeElement inside external visible dialogs', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      hud.update(makeBattleVm());
      const targetPop = env.host.findByClass('nc-target-popover')!;
      const logDrawer = env.host.findByClass('nc-battle-log-drawer')!;

      // 1. Mount a CSS-class-hidden sibling [role="dialog"] (display: none via stylesheet, NO [hidden] attr):
      //    must NOT deadlock [T], [H], or Escape!
      const cssHiddenDlg = env.createEl('div');
      cssHiddenDlg.setAttribute('role', 'dialog');
      cssHiddenDlg.simulatedComputedDisplay = 'none';
      env.docBody.appendChild(cssHiddenDlg);

      const tRes = env.dispatchWindowKeyDown('t');
      expect(tRes.defaultPrevented, 'CSS-hidden dialog must NOT deadlock [T]').toBe(true);
      expect(targetPop.hidden).toBe(false);

      const escRes = env.dispatchWindowKeyDown('Escape');
      expect(escRes.defaultPrevented, 'CSS-hidden dialog must NOT deadlock Escape').toBe(true);
      expect(targetPop.hidden).toBe(true);

      const hRes = env.dispatchWindowKeyDown('h');
      expect(hRes.defaultPrevented, 'CSS-hidden dialog must NOT deadlock [H]').toBe(true);
      expect(logDrawer.hidden).toBe(false);
      env.dispatchWindowKeyDown('Escape');
      cssHiddenDlg.remove();

      // 2. document === null must NOT crash hasVisibleBlockingModal() on [T] / [H] / Escape
      //    Open [T] first so toggling closed & closing via Escape exercise hasVisibleBlockingModal() cleanly
      env.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      const savedDoc = globalThis.document;
      setGlobal('document', null);
      try {
        expect(() => env.dispatchWindowKeyDown('t')).not.toThrow();
        expect(targetPop.hidden).toBe(true);
      } finally {
        setGlobal('document', savedDoc);
      }
      env.dispatchWindowKeyDown('h');
      expect(logDrawer.hidden).toBe(false);
      setGlobal('document', null);
      try {
        expect(() => env.dispatchWindowKeyDown('Escape')).not.toThrow();
        expect(logDrawer.hidden).toBe(true);
        expect(() => env.dispatchWindowKeyDown('h')).not.toThrow();
      } finally {
        setGlobal('document', savedDoc);
      }

      // 3. Text-node activeElement inside an external visible [role="dialog"] outside host container
      //    MUST be recognized by hasOtherVisibleDialog() so mixer closes on update()!
      const mixerToggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = env.host.findByClass('nc-audio-mixer-popover')!;
      mixerToggleBtn.click();
      expect(mixerPopover.hidden).toBe(false);

      const externalDlg = env.createEl('div');
      externalDlg.setAttribute('role', 'dialog');
      // Not appended to host (simulates portal outside HUD container), but connected to document
      const textInsideExternalDlg = {
        nodeType: 3,
        isConnected: true,
        parentElement: externalDlg,
        parentNode: externalDlg,
      };
      env.docObj.activeElement = textInsideExternalDlg;
      hud.update(makeBattleVm());
      expect(
        mixerPopover.hidden,
        'Text-node activeElement inside external visible [role="dialog"] must be detected by hasOtherVisibleDialog()',
      ).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[P2-1] renders non-enraging pact fail (◇ 未成) with muted neutral tone instead of positive jade pact tone', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const vm = makeBattleVm();
      hud.update({
        ...vm,
        battle: {
          ...vm.battle!,
          recentEvents: [
            {
              id: 'calm_fail_1',
              kind: 'bind_fail_rage',
              sourceId: null,
              targetId: null,
              value: 45,
              effectiveness: null,
              label: '结契失败 · 挣脱封印',
              turn: 1,
            },
          ],
        },
      });
      env.dispatchWindowKeyDown('h');
      const drawer = env.host.findByClass('nc-battle-log-drawer')!;
      const badge = drawer.findByClass('nc-battle-log-badge')!;
      expect(badge.textContent).toBe('◇ 未成');
      expect(badge.classList.contains('nc-battle-log-badge--neutral')).toBe(true);
      expect(badge.classList.contains('nc-battle-log-badge--pact')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[P2-2] blocks [I] key while audio mixer is open (consistent with [T]/[H]) so mixer stays open and ExploreScene does not steal focus', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      hud.update(makeBattleVm());
      const mixerToggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerCloseBtn = env.host.findByClass('nc-audio-mixer-close')!;
      const mixerPopover = env.host.findByClass('nc-audio-mixer-popover')!;
      mixerToggleBtn.click();
      expect(mixerPopover.hidden).toBe(false);
      env.docObj.activeElement = mixerCloseBtn;

      const iRes = env.dispatchWindowKeyDown('i', { target: mixerCloseBtn });
      expect(iRes.defaultPrevented, '[I] must be intercepted while mixerOpen').toBe(true);
      expect(iRes.immediateStopped, '[I] must stopImmediatePropagation so ExploreScene does not cycleSkillInspect').toBe(true);
      expect(mixerPopover.hidden).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[P2-3] dialogLayering.isDialogElementVisible walks minimal hidden ancestor stubs and isVisibleConnectedEditable handles string hidden="until-found" stubs', () => {
    const env = installDom();
    const selfDlg = env.createEl('div');
    selfDlg.setAttribute('role', 'dialog');
    env.host.appendChild(selfDlg);

    // 1. Hidden ancestor stub lacking .closest() wrapping a later dialog -> must NOT count as visible!
    const minimalHiddenAncestor = { hidden: true, parentElement: env.host };
    const wrappedDialog = {
      isConnected: true,
      hidden: false,
      parentElement: minimalHiddenAncestor,
      parentNode: minimalHiddenAncestor,
      getAttribute: (k: string) => (k === 'role' ? 'dialog' : null),
    };
    const fakeContainer = {
      querySelectorAll: () => [selfDlg, wrappedDialog],
    };
    expect(
      hasHigherVisibleDialog(
        selfDlg as unknown as HTMLElement,
        fakeContainer as unknown as ParentNode,
      ),
      'dialog wrapped in minimal hidden ancestor stub (no closest) must NOT be treated as visible',
    ).toBe(false);

    // 2. String hidden="until-found" on minimal stub -> must return false in BOTH dialogLayering & hud.ts
    const untilFoundStub = {
      isContentEditable: true,
      hidden: 'until-found',
      parentElement: env.docBody,
    };
    expect(
      isVisibleConnectedEditable(untilFoundStub),
      'dialogLayering: hidden="until-found" stub must return false',
    ).toBe(false);

    selfDlg.remove();
    const onToggleMute = vi.fn();
    const hud = mountHud(env.host as unknown as HTMLElement, { onToggleMute });
    try {
      hud.update(createPreviewViewModelSource('dungeon').getSnapshot());
      env.docObj.activeElement = untilFoundStub;
      const mRes = env.dispatchWindowKeyDown('m', { target: untilFoundStub });
      expect(mRes.defaultPrevented, 'hud.ts: hidden="until-found" stub must NOT deadlock [M]').toBe(true);
      expect(onToggleMute).toHaveBeenCalledTimes(1);
    } finally {
      hud.destroy();
    }
  });
});
