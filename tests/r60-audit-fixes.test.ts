import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractBalancedBlock(css: string, headerPattern: RegExp): string {
  const m = headerPattern.exec(css);
  if (!m) return '';
  const openBrace = css.indexOf('{', m.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }
  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }
  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }
  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) this.parentNode.removeChild(this);
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  private _className = '';
  private _textContent = '';

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  public get className(): string {
    return this._className;
  }
  public set className(val: string) {
    this._className = val;
  }
  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };
  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public getContext(): CanvasRenderingContext2D {
    const noop = (): void => {};
    return {
      save: noop,
      restore: noop,
      setTransform: noop,
      resetTransform: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      fillText: noop,
      strokeText: noop,
      drawImage: noop,
      setLineDash: noop,
      measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
      createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
      createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    } as unknown as CanvasRenderingContext2D;
  }
  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let restoreDom: (() => void) | null = null;

function installFakeDom(): FakeElement {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const host = new FakeElement('div');
  const setGlobal = (key: string, val: unknown): void => {
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
  };
  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', {
    body: host,
    activeElement: null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  setGlobal('window', {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  restoreDom = () => {
    for (const [key, desc] of saved.entries()) {
      if (desc === undefined) delete g[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  };
  return host;
}

afterEach(() => {
  restoreDom?.();
  restoreDom = null;
});

function selectorSpecificity(sel: string): number {
  // Strip :where(...) completely since :where() has 0 specificity per CSS Selectors Level 4
  const stripped = sel.replace(/:where\([^)]*\)/g, '');
  const classesAndPseudo = (stripped.match(/\.[a-zA-Z0-9_-]+|\[[^\]]+\]/g) ?? []).length;
  return classesAndPseudo;
}

describe('R60 Independent Audit (0108f02c) Blocking Fixes (RED -> GREEN)', () => {
  it('[P1] hud.ts truthfully labels non-boss allowEvade:false battles without falsely claiming 镇守不可撤退 in 2-foe, 1-foe, and preview modes', () => {
    const host = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseBattleVm.battle!;
    expect(baseBattle.foes.length).toBeGreaterThanOrEqual(2);

    // 1. Interactive HUD: 2-foe Floor 5 non-boss un-evadable battle
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
      onFlee: () => {},
    });
    try {
      const twoFoeUnEvadable: UiViewModel = {
        ...baseBattleVm,
        battle: {
          ...baseBattle,
          isBoss: false,
          isEliteTrial: false,
          canFlee: false,
        },
      };
      hud.update(twoFoeUnEvadable);
      const fleeBtn = host.findByClass('nc-battle-action-btn--flee')!;
      expect(fleeBtn).not.toBeNull();
      expect(fleeBtn.disabled).toBe(true);
      expect(fleeBtn.textContent).toBe('不可撤退');
      expect(fleeBtn.title).toBe('此战绝路封锁，不可撤退');
      expect(fleeBtn.title).not.toContain('镇守');
      expect(findForbiddenTerm(fleeBtn.title)).toBeNull();

      // 2. Interactive HUD: 1-foe remaining Floor 5 non-boss un-evadable battle (showTargetCycle === false)
      const oneFoeUnEvadable: UiViewModel = {
        ...baseBattleVm,
        battle: {
          ...baseBattle,
          foes: [baseBattle.foes[0]!],
          isBoss: false,
          isEliteTrial: false,
          canFlee: false,
        },
      };
      hud.update(oneFoeUnEvadable);
      expect(fleeBtn.disabled).toBe(true);
      expect(fleeBtn.textContent).toBe('绝路不可撤退');
      expect(fleeBtn.textContent).not.toContain('镇守');
      expect(fleeBtn.title).toBe('此战绝路封锁，不可撤退');

      // 3. Boss & Elite Trial battles remain truthful & unchanged
      hud.update({
        ...baseBattleVm,
        battle: { ...baseBattle, foes: [baseBattle.foes[0]!], isBoss: true, isEliteTrial: false, canFlee: false },
      });
      expect(fleeBtn.textContent).toBe('镇守不可撤退');
      expect(fleeBtn.title).toBe('镇守首领不可撤退');

      hud.update({
        ...baseBattleVm,
        battle: { ...baseBattle, foes: [baseBattle.foes[0]!], isBoss: false, isEliteTrial: true, canFlee: false },
      });
      expect(fleeBtn.textContent).toBe('试炼不可撤退');
      expect(fleeBtn.title).toBe('精锐试炼不可撤退');
    } finally {
      hud.destroy();
    }

    // 4. Non-interactive / preview HUD preserves no-flee hint for non-boss allowEvade:false
    const previewHud = mountHud(host as unknown as HTMLElement);
    try {
      previewHud.update({
        ...baseBattleVm,
        battle: { ...baseBattle, isBoss: false, isEliteTrial: false, canFlee: false },
      });
      const hint = host.findByClass('nc-battle-hint-pill')!;
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).toBe('此战不可撤退 · [R] 重开');
      expect(hint.textContent).not.toContain('镇守');
    } finally {
      previewHud.destroy();
    }
  });

  it('[P2] keeps 720p .nc-relic-panel non-empty rule at (0,1,0) specificity so <=660px (98px/2px) & 720p .nc-relic-panel--has-synergies (gap:3px) win cleanly with zero clipping', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const block780 = extractBalancedBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    // 1. Must NOT use (0,2,0) `.nc-relic-panel:not(.nc-relic-panel--empty)` inside @media (max-height: 780px)
    expect(block780).not.toMatch(/\.nc-relic-panel:not\(\.nc-relic-panel--empty\)\s*\{/);

    // 2. Must use zero-specificity `:where(:not(.nc-relic-panel--empty))` -> specificity (0,1,0)
    const whereMatch = /(\.nc-relic-panel:where\(:not\(\.nc-relic-panel--empty\)\))\s*\{([^}]*)\}/.exec(block780);
    expect(whereMatch).not.toBeNull();
    expect(selectorSpecificity(whereMatch![1]!)).toBe(1);

    // 3. Inside @media (max-height: 780px), .nc-relic-panel--has-synergies MUST cascade after it with gap: 3px
    //    so 1280x720 inner height = 18.2 + 3 + 56 + 3 + 23 = 103.2px <= 104px (116px - 10px pad - 2px border)
    const afterWhere = block780.slice(whereMatch!.index + whereMatch![0].length);
    const syn780 = /\.nc-relic-panel--has-synergies\s*\{([^}]*)\}/.exec(afterWhere);
    expect(syn780).not.toBeNull();
    expect(syn780![1]).toMatch(/gap:\s*3px/);
    const gap720 = Number.parseInt(/gap:\s*(\d+)px/.exec(syn780![1]!)?.[1] ?? '99', 10);
    const innerHeight720 = 18.2 + gap720 + 56 + gap720 + 23;
    expect(innerHeight720).toBeLessThanOrEqual(104);

    // 4. At <= 660px, trailing @media (max-height: 660px) .nc-relic-panel--has-synergies (specificity 0,1,0)
    //    now strictly wins over 780p (also 0,1,0, earlier in stylesheet) -> max-height: 98px; gap: 2px; padding: 4px 8px;
    const last660Idx = css.lastIndexOf('@media (max-height: 660px)');
    const last780Idx = css.lastIndexOf('@media (max-height: 780px)');
    expect(last660Idx).toBeGreaterThan(last780Idx);
    const tail660 = extractBalancedBlock(css.slice(last660Idx), /@media\s*\(\s*max-height:\s*660px\s*\)/);
    expect(tail660).toMatch(/\.nc-relic-panel--has-synergies\s*\{[^}]*max-height:\s*98px[^}]*gap:\s*2px[^}]*padding:\s*4px\s+8px/s);
  });
});
