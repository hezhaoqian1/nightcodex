import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleEventView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface FakeListener {
  readonly type: string;
  readonly listener: (event: unknown) => void;
}

function hasClassToken(className: string, token: string): boolean {
  return className.split(/\s+/).filter(Boolean).includes(token);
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
  public width = 0;
  public height = 0;
  public value = '';
  public blurCalls = 0;
  public focusCalls = 0;
  private readonly docRef: { activeElement: unknown };
  private readonly bodyRef: FakeElement | null;
  private readonly omitClassList: boolean;

  constructor(
    tag: string,
    docRef: { activeElement: unknown },
    bodyRef: FakeElement | null,
    omitClassList = false,
  ) {
    this.tagName = tag.toUpperCase();
    this.docRef = docRef;
    this.bodyRef = bodyRef;
    this.omitClassList = omitClassList;
  }

  public get classList():
    | {
        contains(token: string): boolean;
        add(...tokens: string[]): void;
        remove(...tokens: string[]): void;
        toggle(token: string, force?: boolean): boolean;
      }
    | undefined {
    if (this.omitClassList) {
      return undefined;
    }
    const self = this;
    return {
      contains(token: string): boolean {
        return hasClassToken(self.className, token);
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

  public get innerHTML(): string {
    throw new Error('innerHTML must never be accessed in HUD');
  }

  public set innerHTML(_v: string) {
    throw new Error('innerHTML must never be assigned in HUD');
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
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children = [];
    this.textContent = '';
    for (const n of nodes) {
      this.appendChild(n);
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
      if (selector.startsWith('.') && hasClassToken(cur.className, selector.slice(1))) {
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

  public dispatch(
    type: string,
    extra: Record<string, unknown> = {},
  ): { defaultPrevented: boolean; propagationStopped: boolean; immediateStopped: boolean } {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const ev = {
      type,
      target: this,
      currentTarget: this,
      relatedTarget: null,
      detail: 0,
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
        immediateStopped = true;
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
          if (immediateStopped) break;
        }
      }
      cur = cur.parentElement;
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  }

  public click(): { defaultPrevented: boolean; propagationStopped: boolean; immediateStopped: boolean } {
    return this.dispatch('click', { detail: 1 });
  }

  public blur(): void {
    this.blurCalls += 1;
    if (this.docRef.activeElement === this) {
      this.docRef.activeElement = this.bodyRef;
    }
  }

  public focus(): void {
    this.focusCalls += 1;
    this.docRef.activeElement = this;
  }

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
    return this.findAll((el) => hasClassToken(el.className, token))[0] ?? null;
  }

  public getFullText(): string {
    if (this.children.length === 0) return this.textContent;
    return this.textContent + this.children.map((c) => c.getFullText()).join('');
  }
}

const origGlobals = new Map<string, PropertyDescriptor | undefined>();

function setGlobal(key: string, val: unknown): void {
  if (!origGlobals.has(key)) {
    origGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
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

function installDom(opts?: { omitDataset?: boolean; omitClassList?: boolean }) {
  const docObj: {
    body: FakeElement | null;
    activeElement: unknown;
    createElement: (tag: string) => FakeElement;
    querySelectorAll: (sel: string) => FakeElement[];
    addEventListener: (type: string, listener: (e: unknown) => void) => void;
    removeEventListener: (type: string, listener: (e: unknown) => void) => void;
  } = {
    body: null,
    activeElement: null,
    createElement: () => {
      throw new Error('not initialized');
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const docBody = new FakeElement('body', docObj, null, opts?.omitClassList === true);
  docObj.body = docBody;
  docObj.activeElement = docBody;
  const host = new FakeElement('div', docObj, docBody, opts?.omitClassList === true);
  docBody.appendChild(host);
  const winListeners: FakeListener[] = [];
  const docListeners: FakeListener[] = [];

  const createEl = (tag: string): FakeElement => {
    const el = new FakeElement(tag, docObj, docBody, opts?.omitClassList === true);
    if (opts?.omitDataset) {
      el.dataset = undefined;
    }
    return el;
  };

  docObj.createElement = createEl;
  docObj.querySelectorAll = (sel: string) => docBody.querySelectorAll(sel);
  docObj.addEventListener = (type: string, listener: (e: unknown) => void) => {
    docListeners.push({ type, listener });
  };
  docObj.removeEventListener = (type: string, listener: (e: unknown) => void) => {
    const idx = docListeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) docListeners.splice(idx, 1);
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
    getComputedStyle() {
      return { display: 'block', visibility: 'visible' };
    },
  };

  setGlobal('document', docObj);
  setGlobal('window', winObj);

  const dispatchWindowKeyDown = (key: string, extra: Record<string, unknown> = {}) => {
    let defaultPrevented = false;
    let propagationStopped = false;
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
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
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
    return { defaultPrevented, propagationStopped, immediateStopped };
  };

  return { docBody, host, docObj, winObj, docListeners, winListeners, dispatchWindowKeyDown };
}

function makeThreeFoeSnipeBattleVm(overrides?: {
  readonly turn?: number;
  readonly hasExplicitTarget?: boolean;
  readonly foePrefix?: string;
  readonly recentEvents?: readonly BattleEventView[];
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseFoe = base.battle!.foes[0]!;
  const prefix = overrides?.foePrefix ?? 'foe';
  const foe0: UnitView = {
    ...baseFoe,
    instanceId: `${prefix}_front_1`,
    name: '玄甲前兽',
    row: 'front',
    hp: 80,
    maxHp: 100,
    isBoss: false,
  };
  const foe1: UnitView = {
    ...baseFoe,
    instanceId: `${prefix}_back_2`,
    name: '裂雾蚀兽',
    row: 'back',
    hp: 45,
    maxHp: 60,
    isBoss: false,
  };
  const foe2: UnitView = {
    ...baseFoe,
    instanceId: `${prefix}_back_3`,
    name: '孤灯哨兽',
    row: 'back',
    hp: 38,
    maxHp: 55,
    isBoss: false,
  };
  return {
    ...base,
    battle: {
      ...base.battle!,
      turn: overrides?.turn ?? 1,
      hasExplicitTarget: overrides?.hasExplicitTarget ?? false,
      foes: [foe0, foe1, foe2],
      livingFoeCount: 3,
      selectedTargetName: foe0.name,
      selectedTargetRow: 'front',
      binding: {
        ...base.battle!.binding!,
        targetInstanceId: foe0.instanceId,
        targetName: foe0.name,
        targetRow: 'front',
      },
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
      recentEvents: overrides?.recentEvents ?? [],
    },
  };
}

afterEach(() => {
  restoreGlobals();
});

describe('R123 — Battle Log Filter Pills, Default Front Tab Distinction & Target Tab Keyboard Nav', () => {
  it('[1] filters [H] battle log between 全部 and 关键 with exact counts, empty-key fallback, auto-reset on new battle & destroy(), mouse blur safety, and minimal DOM stub support', () => {
    const env = installDom({ omitClassList: true });
    const docBefore = env.docListeners.length;
    const winBefore = env.winListeners.length;
    const onUiSound = vi.fn();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onUiSound,
    });
    const origCreateEl = env.docObj.createElement;

    try {
      const baseVm = makeThreeFoeSnipeBattleVm({ turn: 1 });
      const allyId = baseVm.battle!.allies[0]!.instanceId;
      const foeId = baseVm.battle!.foes[0]!.instanceId;

      // Start with ONLY non-key routine events (regular hit, resisted hit, heal)
      const routineEvents: readonly BattleEventView[] = [
        {
          id: 'r123_hit_1',
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 12,
          effectiveness: 'neutral',
          label: '命中 12',
          turn: 1,
        },
        {
          id: 'r123_resist_1',
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 5,
          effectiveness: 'disadvantage',
          label: '命中 5',
          turn: 1,
        },
        {
          id: 'r123_heal_1',
          kind: 'heal',
          sourceId: allyId,
          targetId: allyId,
          value: 8,
          effectiveness: null,
          label: '回复 8',
          turn: 1,
        },
      ];
      hud.update(makeThreeFoeSnipeBattleVm({ turn: 1, recentEvents: routineEvents }));
      // Strip .dataset on subsequent dynamically created elements (battle log groups/items)
      env.docObj.createElement = (tag: string) => {
        const el = origCreateEl(tag);
        el.dataset = undefined;
        return el;
      };
      env.dispatchWindowKeyDown('h');

      const drawer = env.host.findByClass('nc-battle-log-drawer')!;
      const countEl = drawer.findByClass('nc-battle-log-count')!;
      const filterBtns = drawer.findAll((el) => hasClassToken(el.className, 'nc-battle-log-filter'));
      expect(filterBtns).toHaveLength(2);
      const allBtn = filterBtns[0]!;
      const keyBtn = filterBtns[1]!;
      // Strip .dataset on both filter buttons to verify readHudDataAttrSafe / getAttribute fallback
      allBtn.dataset = undefined;
      keyBtn.dataset = undefined;

      expect(allBtn.textContent).toBe('全部');
      expect(keyBtn.textContent).toBe('关键');
      expect(allBtn.getAttribute('aria-pressed')).toBe('true');
      expect(keyBtn.getAttribute('aria-pressed')).toBe('false');
      expect(hasClassToken(allBtn.className, 'nc-battle-log-filter--active')).toBe(true);
      expect(hasClassToken(keyBtn.className, 'nc-battle-log-filter--active')).toBe(false);
      expect(allBtn.getAttribute('data-log-filter')).toBe('all');
      expect(keyBtn.getAttribute('data-log-filter')).toBe('key');
      expect(countEl.textContent).toBe('最近 3/36 条 · [Esc] 关闭');
      expect(drawer.findAll((el) => hasClassToken(el.className, 'nc-battle-log-item'))).toHaveLength(3);

      // Click 「关键」 while only non-key events exist -> K=0 / N=3 fallback copy + blur + stopPropagation!
      env.docObj.activeElement = keyBtn;
      const keyClickRes = keyBtn.click();
      expect(keyClickRes.propagationStopped, 'filter click must stopPropagation').toBe(true);
      expect(keyBtn.blurCalls, 'filter click must blur button via blurSafe').toBeGreaterThanOrEqual(1);
      expect(env.docObj.activeElement, 'filter click must not trap keyboard focus').toBe(env.docBody);
      expect(keyBtn.getAttribute('aria-pressed')).toBe('true');
      expect(allBtn.getAttribute('aria-pressed')).toBe('false');
      expect(hasClassToken(keyBtn.className, 'nc-battle-log-filter--active')).toBe(true);
      expect(hasClassToken(allBtn.className, 'nc-battle-log-filter--active')).toBe(false);
      expect(countEl.textContent).toBe('关键 0/3 条 · [Esc] 关闭');
      expect(drawer.getFullText()).toContain('当前尚无关键拐点记录，点「全部」查看完整战报');
      expect(drawer.findAll((el) => hasClassToken(el.className, 'nc-battle-log-item'))).toHaveLength(0);

      // Turn 2 adds turning points: shield_break, boss interrupt (boss_intro -> interrupt),
      // boss phase shift (boss_intro -> phase), advantage hit, crit, pact success, swap, faint
      const mixedTurn2Events: readonly BattleEventView[] = [
        {
          id: 'r123_t2_hit',
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 11,
          effectiveness: 'neutral',
          label: '命中 11',
          turn: 2,
        },
        {
          id: 'r123_t2_break',
          kind: 'shield_break',
          sourceId: allyId,
          targetId: foeId,
          value: null,
          effectiveness: null,
          label: '护盾击破',
          turn: 2,
        },
        {
          id: 'r123_t2_interrupt',
          kind: 'boss_intro',
          sourceId: allyId,
          targetId: foeId,
          value: 20,
          effectiveness: null,
          label: '破招打断首领蓄力',
          turn: 2,
        },
        {
          id: 'r123_t2_phase',
          kind: 'boss_intro',
          sourceId: null,
          targetId: foeId,
          value: 2,
          effectiveness: null,
          label: '首领转阶 · 浊渊唤潮',
          turn: 2,
        },
        {
          id: 'r123_t2_adv',
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 24,
          effectiveness: 'advantage',
          label: '命中 24',
          turn: 2,
        },
        {
          id: 'r123_t2_crit',
          kind: 'crit',
          sourceId: allyId,
          targetId: foeId,
          value: 33,
          effectiveness: 'neutral',
          label: '暴击 33',
          turn: 2,
        },
        {
          id: 'r123_t2_pact',
          kind: 'bind_success',
          sourceId: allyId,
          targetId: foeId,
          value: null,
          effectiveness: null,
          label: '结契入谱',
          turn: 2,
        },
        {
          id: 'r123_t2_swap',
          kind: 'swap',
          sourceId: allyId,
          targetId: allyId,
          value: null,
          effectiveness: null,
          label: '切换主战夜兽',
          turn: 2,
        },
        {
          id: 'r123_t2_faint',
          kind: 'faint',
          sourceId: null,
          targetId: foeId,
          value: null,
          effectiveness: null,
          label: '击倒敌兽',
          turn: 2,
        },
      ];
      hud.update(makeThreeFoeSnipeBattleVm({ turn: 2, recentEvents: mixedTurn2Events }));

      // Total N = 3 + 9 = 12, key K = 8 (only Turn 2 has key entries -> Turn 1 group omitted)
      expect(countEl.textContent).toBe('关键 8/12 条 · [Esc] 关闭');
      const keyItems = drawer.findAll((el) => hasClassToken(el.className, 'nc-battle-log-item'));
      expect(keyItems).toHaveLength(8);
      const keyGroups = drawer.findAll((el) => hasClassToken(el.className, 'nc-battle-log-group'));
      expect(keyGroups).toHaveLength(1);
      expect(keyGroups[0]!.getAttribute('data-turn')).toBe('2');
      const fullKeyText = drawer.getFullText();
      expect(fullKeyText).toContain('护盾击破');
      expect(fullKeyText).toContain('破招打断首领蓄力');
      expect(fullKeyText).toContain('首领转阶 · 浊渊唤潮');
      expect(fullKeyText).toContain('造成 24 伤');
      expect(fullKeyText).toContain('暴击 33 伤');
      expect(fullKeyText).toContain('结契入谱');
      expect(fullKeyText).toContain('切换主战夜兽');
      expect(fullKeyText).toContain('击倒敌兽');
      expect(fullKeyText).not.toContain('造成 12 伤');
      expect(fullKeyText).not.toContain('造成 11 伤');
      expect(findForbiddenTerm(fullKeyText)).toBeNull();
      expect(fullKeyText).not.toContain('★');
      expect(fullKeyText).not.toContain('掉血');

      // Switch back to 「全部」 -> shows all 12 entries across both turns
      env.docObj.activeElement = allBtn;
      const allClickRes = allBtn.click();
      expect(allClickRes.propagationStopped).toBe(true);
      expect(allBtn.blurCalls).toBeGreaterThanOrEqual(1);
      expect(env.docObj.activeElement).toBe(env.docBody);
      expect(countEl.textContent).toBe('最近 12/36 条 · [Esc] 关闭');
      expect(drawer.findAll((el) => hasClassToken(el.className, 'nc-battle-log-item'))).toHaveLength(12);

      // Switch to 「关键」, then enter a brand-new battle (different foe roster) -> filter MUST auto-reset to 'all'!
      keyBtn.click();
      expect(keyBtn.getAttribute('aria-pressed')).toBe('true');
      hud.update(
        makeThreeFoeSnipeBattleVm({
          turn: 1,
          foePrefix: 'battle2_foe',
          recentEvents: [
            {
              id: 'b2_hit_1',
              kind: 'hit',
              sourceId: allyId,
              targetId: 'battle2_foe_front_1',
              value: 9,
              effectiveness: 'neutral',
              label: '命中 9',
              turn: 1,
            },
          ],
        }),
      );
      expect(allBtn.getAttribute('aria-pressed')).toBe('true');
      expect(keyBtn.getAttribute('aria-pressed')).toBe('false');
      expect(hasClassToken(allBtn.className, 'nc-battle-log-filter--active')).toBe(true);
      expect(hasClassToken(keyBtn.className, 'nc-battle-log-filter--active')).toBe(false);
      expect(countEl.textContent).toBe('最近 1/36 条 · [Esc] 关闭');
      expect(drawer.getFullText()).toContain('造成 9 伤');

      // Switch to 「关键」 again, then destroy() -> auto-resets filter & leaks 0 listeners!
      keyBtn.click();
      expect(keyBtn.getAttribute('aria-pressed')).toBe('true');
      hud.destroy();
      expect(allBtn.getAttribute('aria-pressed')).toBe('true');
      expect(keyBtn.getAttribute('aria-pressed')).toBe('false');
      expect(hasClassToken(allBtn.className, 'nc-battle-log-filter--active')).toBe(true);
      expect(hasClassToken(keyBtn.className, 'nc-battle-log-filter--active')).toBe(false);
      expect(allBtn.listeners).toHaveLength(0);
      expect(keyBtn.listeners).toHaveLength(0);
      expect(drawer.listeners).toHaveLength(0);
      expect(env.docListeners).toHaveLength(docBefore);
      expect(env.winListeners).toHaveLength(winBefore);
    } finally {
      hud.destroy();
    }
  });

  it('[2] distinguishes nc-target-pop-tab--default before 1st [Tab] vs nc-target-pop-tab--locked after 1st [Tab]', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const vm = makeThreeFoeSnipeBattleVm({ hasExplicitTarget: false });
      hud.update(vm);
      env.dispatchWindowKeyDown('t');

      const targetPop = env.host.findByClass('nc-target-popover')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const tabsBefore = tabsWrap.findAll((el) => hasClassToken(el.className, 'nc-target-pop-tab'));
      expect(tabsBefore).toHaveLength(3);

      // Before 1st [Tab]: front default tab carries --default (and ◇), NOT --locked (or ◎)
      expect(tabsBefore[0]!.textContent).toBe('◇ 前·玄甲前兽');
      expect(hasClassToken(tabsBefore[0]!.className, 'nc-target-pop-tab--default')).toBe(true);
      expect(hasClassToken(tabsBefore[0]!.className, 'nc-target-pop-tab--locked')).toBe(false);
      expect(hasClassToken(tabsBefore[0]!.className, 'nc-target-pop-tab--active')).toBe(true);
      expect(hasClassToken(tabsBefore[1]!.className, 'nc-target-pop-tab--default')).toBe(false);
      expect(hasClassToken(tabsBefore[2]!.className, 'nc-target-pop-tab--default')).toBe(false);

      // Inspecting back foe while still !explicitLock keeps --default on front tab
      tabsBefore[1]!.click();
      const tabsInspectBack = tabsWrap.findAll((el) => hasClassToken(el.className, 'nc-target-pop-tab'));
      expect(hasClassToken(tabsInspectBack[0]!.className, 'nc-target-pop-tab--default')).toBe(true);
      expect(hasClassToken(tabsInspectBack[0]!.className, 'nc-target-pop-tab--active')).toBe(false);
      expect(hasClassToken(tabsInspectBack[0]!.className, 'nc-target-pop-tab--locked')).toBe(false);
      expect(hasClassToken(tabsInspectBack[1]!.className, 'nc-target-pop-tab--active')).toBe(true);

      // After 1st [Tab] (hasExplicitTarget: true): front tab flips from --default to --locked (◎)
      hud.update(makeThreeFoeSnipeBattleVm({ hasExplicitTarget: true }));
      const tabsAfter = tabsWrap.findAll((el) => hasClassToken(el.className, 'nc-target-pop-tab'));
      expect(tabsAfter[0]!.textContent).toBe('◎ 前·玄甲前兽');
      expect(hasClassToken(tabsAfter[0]!.className, 'nc-target-pop-tab--default')).toBe(false);
      expect(hasClassToken(tabsAfter[0]!.className, 'nc-target-pop-tab--locked')).toBe(true);
      expect(hasClassToken(tabsAfter[1]!.className, 'nc-target-pop-tab--default')).toBe(false);
      expect(hasClassToken(tabsAfter[1]!.className, 'nc-target-pop-tab--locked')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[3] supports WAI-ARIA ArrowLeft/ArrowRight/Home/End inside .nc-target-pop-tabs with focus restoration while ignoring outside focus & mixerOpen and keeping pointer clicks blurred', () => {
    const env = installDom();
    const onUiSound = vi.fn();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onUiSound,
    });

    try {
      const vm = makeThreeFoeSnipeBattleVm({ hasExplicitTarget: true });
      hud.update(vm);
      env.dispatchWindowKeyDown('t');

      const targetPop = env.host.findByClass('nc-target-popover')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;
      const getTabs = () => tabsWrap.findAll((el) => hasClassToken(el.className, 'nc-target-pop-tab'));

      expect(titleEl.textContent).toBe('玄甲前兽');
      expect(getTabs()).toHaveLength(3);

      // 1. External interactive focus (e.g. an external button) -> ArrowRight MUST be ignored;
      //    while BODY / targetPopover focus when [T] is open switches tabs directly without stealing BODY focus!
      const extBtn = document.createElement('button') as unknown as FakeElement;
      env.docBody.appendChild(extBtn);
      env.docObj.activeElement = extBtn;
      const extRes = env.dispatchWindowKeyDown('ArrowRight', { target: extBtn });
      expect(extRes.defaultPrevented).toBe(false);
      expect(titleEl.textContent).toBe('玄甲前兽');

      env.docObj.activeElement = env.docBody;
      const bodyRightRes = env.dispatchWindowKeyDown('ArrowRight');
      expect(bodyRightRes.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('裂雾蚀兽');
      expect(env.docObj.activeElement, 'ArrowRight from BODY must preserve BODY focus').toBe(env.docBody);

      env.docObj.activeElement = targetPop;
      const onPopoverLeftRes = env.dispatchWindowKeyDown('ArrowLeft', { target: targetPop });
      expect(onPopoverLeftRes.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('玄甲前兽');

      // 2. Focus INSIDE .nc-target-pop-tabs on tab 0 -> ArrowRight moves to tab 1 & restores focus
      let tabs = getTabs();
      tabs[0]!.focus();
      expect(env.docObj.activeElement).toBe(tabs[0]);
      const right1 = tabs[0]!.dispatch('keydown', { key: 'ArrowRight' });
      expect(right1.defaultPrevented).toBe(true);
      expect(right1.propagationStopped).toBe(true);
      expect(titleEl.textContent).toBe('裂雾蚀兽');
      tabs = getTabs();
      expect(hasClassToken(tabs[1]!.className, 'nc-target-pop-tab--active')).toBe(true);
      expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
      expect(env.docObj.activeElement, 'ArrowRight must focus newly active tab 1').toBe(tabs[1]);

      // ArrowRight via window dispatch from tab 1 -> moves to tab 2 & restores focus
      const right2 = env.dispatchWindowKeyDown('ArrowRight', { target: tabs[1] });
      expect(right2.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('孤灯哨兽');
      tabs = getTabs();
      expect(hasClassToken(tabs[2]!.className, 'nc-target-pop-tab--active')).toBe(true);
      expect(env.docObj.activeElement, 'ArrowRight must focus newly active tab 2').toBe(tabs[2]);

      // ArrowRight wraps around from last tab (2) -> tab 0
      const rightWrap = tabs[2]!.dispatch('keydown', { key: 'ArrowRight' });
      expect(rightWrap.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('玄甲前兽');
      tabs = getTabs();
      expect(hasClassToken(tabs[0]!.className, 'nc-target-pop-tab--active')).toBe(true);
      expect(env.docObj.activeElement, 'ArrowRight wrap must focus tab 0').toBe(tabs[0]);

      // ArrowLeft wraps around from tab 0 -> last tab (2)
      const leftWrap = tabs[0]!.dispatch('keydown', { key: 'ArrowLeft' });
      expect(leftWrap.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('孤灯哨兽');
      tabs = getTabs();
      expect(hasClassToken(tabs[2]!.className, 'nc-target-pop-tab--active')).toBe(true);
      expect(env.docObj.activeElement, 'ArrowLeft wrap must focus tab 2').toBe(tabs[2]);

      // Home jumps to tab 0 & restores focus
      const homeRes = tabs[2]!.dispatch('keydown', { key: 'Home' });
      expect(homeRes.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('玄甲前兽');
      tabs = getTabs();
      expect(hasClassToken(tabs[0]!.className, 'nc-target-pop-tab--active')).toBe(true);
      expect(env.docObj.activeElement, 'Home must focus tab 0').toBe(tabs[0]);

      // End jumps to last tab (2) & restores focus
      const endRes = tabs[0]!.dispatch('keydown', { key: 'End' });
      expect(endRes.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('孤灯哨兽');
      tabs = getTabs();
      expect(hasClassToken(tabs[2]!.className, 'nc-target-pop-tab--active')).toBe(true);
      expect(env.docObj.activeElement, 'End must focus last tab').toBe(tabs[2]);

      // 3. Real mouse click (detail: 1) STILL blurs back to body so [Space]/[J]/[K]/[L] keep working
      tabs[1]!.focus();
      tabs[1]!.click();
      expect(titleEl.textContent).toBe('裂雾蚀兽');
      tabs = getTabs();
      expect(tabs.some((t) => env.docObj.activeElement === t)).toBe(false);
      expect(env.docObj.activeElement).toBe(env.docBody);

      // 4. While mixerOpen is true -> ArrowLeft/ArrowRight MUST be ignored even if focus were on a tab
      const mixerBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      mixerBtn.click();
      const tabsWhileMixer = getTabs();
      if (tabsWhileMixer.length > 0) {
        env.docObj.activeElement = tabsWhileMixer[0];
        const mixerRes = tabsWhileMixer[0]!.dispatch('keydown', { key: 'ArrowRight' });
        expect(mixerRes.defaultPrevented).toBe(false);
      }
      const winMixerRes = env.dispatchWindowKeyDown('ArrowRight');
      expect(winMixerRes.defaultPrevented).toBe(false);

      // 5. Destroy removes keydown listener from tabsWrap cleanly
      hud.destroy();
      expect(tabsWrap.listeners).toHaveLength(0);
    } finally {
      hud.destroy();
    }
  });

  it('[4] enforces CSS & source hygiene (.nc-battle-log-filter, .nc-target-pop-tab--default dashed border, >=12px font, balanced braces, no unreachable mixerOpen in cycleSkillInspect)', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    // Balanced braces
    expect((stripped.match(/\{/g) ?? []).length).toBe((stripped.match(/\}/g) ?? []).length);

    // Media ordering redline: @media (max-height: 780px) before @media (max-height: 660px)
    const idx780 = stripped.indexOf('@media (max-height: 780px)');
    const idx660 = stripped.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);

    // Required selectors & dashed warm-amber cue for .nc-target-pop-tab--default
    expect(stripped).toContain('.nc-battle-log-filters');
    expect(stripped).toContain('.nc-battle-log-filter');
    expect(stripped).toContain('.nc-battle-log-filter--active');
    const defaultTabMatch = /\.nc-target-pop-tab--default\s*\{([^}]*)\}/.exec(stripped);
    expect(defaultTabMatch, 'Missing .nc-target-pop-tab--default rule').not.toBeNull();
    expect(defaultTabMatch![1]).toMatch(/border-style:\s*dashed/);

    // Zero banned patterns in newly added rules
    const addedBlocks =
      stripped.match(/(?:\.nc-battle-log-filter|\.nc-target-pop-tab--default)[^{]*\{[^}]*\}/g) ?? [];
    expect(addedBlocks.length).toBeGreaterThanOrEqual(4);
    for (const block of addedBlocks) {
      const lower = block.toLowerCase();
      expect(lower).not.toContain('#ffffff');
      expect(lower).not.toContain('#000000');
      expect(lower).not.toContain('backdrop-filter');
      expect(lower).not.toContain('100vh');
      for (const fm of block.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
        expect(Number.parseFloat(fm[1]!)).toBeGreaterThanOrEqual(12);
      }
    }

    // [Audit ec52b9a0 P2] Reduced-motion coverage: .nc-battle-log-filter must be covered in all 4 reduced-motion selector lists
    expect(stripped).toContain('[data-nc-motion="reduced"] .nc-battle-log-filter');
    expect(stripped).toContain('.nc-hud--reduced-motion .nc-battle-log-filter');
    expect(stripped).toContain('.nc-motion--reduced .nc-battle-log-filter');
    expect(stripped).toContain(
      ':not([data-nc-motion="full"]):not(.nc-motion--full) > .nc-hud .nc-battle-log-filter',
    );

    // Source hygiene: unreachable `if (mixerOpen) { setMixerOpen(false); }` removed from cycleSkillInspect()
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    const cycleMatch = /function cycleSkillInspect\(\): number \| null \{([\s\S]*?)\n  \}/.exec(hudSrc);
    expect(cycleMatch, 'Missing cycleSkillInspect()').not.toBeNull();
    expect(cycleMatch![1]).not.toContain('setMixerOpen(false)');
  });
});
