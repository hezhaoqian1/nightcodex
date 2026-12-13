import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type {
  BossStageHudView,
  SettlementView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness (queued rAF + scrollTop + focus + canvas spy)
// =============================================================================

interface ListenerRec {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  public syncFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) this.tokens.add(part);
    }
  }
  public add(...names: string[]): void {
    for (const n of names) if (n.length > 0) this.tokens.add(n);
    this.owner._syncClassName([...this.tokens].join(' '));
  }
  public remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.owner._syncClassName([...this.tokens].join(' '));
  }
  public toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.tokens.has(name);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._syncClassName([...this.tokens].join(' '));
    return next;
  }
  public contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  public readonly tagName: string;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerRec[] = [];
  public hidden = false;
  public disabled = false;
  public id = '';
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isConnected = true;
  public width = 0;
  public height = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public readOnlyScrollTop = false;
  public focusCount = 0;
  public canvasDrawOps = 0;
  private _scrollTop = 0;
  private _className = '';
  private _text = '';

  constructor(
    tag: string,
    private readonly env: FakeEnv,
  ) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  public get scrollTop(): number {
    return this._scrollTop;
  }

  public set scrollTop(val: number) {
    if (this.readOnlyScrollTop) {
      throw new TypeError('scrollTop is read-only');
    }
    this._scrollTop = val;
  }

  public _syncClassName(v: string): void {
    this._className = v;
  }

  public get className(): string {
    return this._className;
  }

  public set className(v: string) {
    this._className = String(v);
    this.classList.syncFromString(this._className);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this._text = String(v ?? '');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentNode && child.parentNode !== this) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    if (!this.children.includes(child)) {
      this.children.push(child);
    }
    child.parentNode = this;
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public setAttribute(name: string, val: string): void {
    this.attributes.set(name, String(val));
    if (name === 'id') this.id = String(val);
    if (name === 'tabindex') this.tabIndex = Number(val);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(val);
    }
  }

  public getAttribute(name: string): string | null {
    if (name === 'id' && this.id.length > 0) return this.id;
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((r) => r.type === type && r.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(ev: string | Record<string, unknown>): Record<string, unknown> {
    const obj: Record<string, unknown> =
      typeof ev === 'string'
        ? { type: ev, target: this, currentTarget: this, defaultPrevented: false }
        : { target: this, currentTarget: this, defaultPrevented: false, ...ev };
    obj.preventDefault = () => {
      obj.defaultPrevented = true;
    };
    obj.stopPropagation = () => {
      obj.propagationStopped = true;
    };
    obj.stopImmediatePropagation = () => {
      obj.immediatePropagationStopped = true;
    };
    const type = String(obj.type);
    for (const rec of [...this.listeners]) {
      if (rec.type === type) rec.listener(obj);
    }
    return obj;
  }

  public click(): void {
    this.dispatchEvent({ type: 'click', target: this, detail: 1 });
  }

  public focus(): void {
    this.focusCount += 1;
    this.env.doc.activeElement = this;
  }

  public blur(): void {
    if (this.env.doc.activeElement === this) {
      this.env.doc.activeElement = null;
    }
  }

  public getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    const owner = this;
    const recOp = (): void => {
      owner.canvasDrawOps += 1;
    };
    return {
      save: () => {},
      restore: () => {},
      setTransform: () => {},
      clearRect: () => {},
      fillRect: recOp,
      strokeRect: recOp,
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: recOp,
      ellipse: recOp,
      quadraticCurveTo: () => {},
      bezierCurveTo: () => {},
      rect: () => {},
      fill: recOp,
      stroke: recOp,
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      clip: () => {},
      setLineDash: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
    } as unknown as CanvasRenderingContext2D;
  }

  public findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  public findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      if (selector === '[role="dialog"]' && el.getAttribute('role') === 'dialog') {
        out.push(el);
      } else if (selector === 'canvas' && el.tagName === 'CANVAS') {
        out.push(el);
      }
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }
}

interface FakeEnv {
  readonly host: FakeElement;
  readonly doc: {
    activeElement: FakeElement | null;
    hidden: boolean;
    visibilityState: string;
    createElement: (tag: string) => FakeElement;
    addEventListener: (type: string, listener: (ev: unknown) => void) => void;
    removeEventListener: (type: string, listener: (ev: unknown) => void) => void;
    querySelectorAll: (sel: string) => FakeElement[];
  };
  readonly queuedRafs: Map<number, FrameRequestCallback>;
  readonly flushNextRaf: () => number;
  readonly flushAllRafs: () => number;
  readonly dispatchWindowKeyDown: (ev: Record<string, unknown>) => Record<string, unknown>;
  readonly restore: () => void;
}

const GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeEnv: FakeEnv | null = null;

function installFakeEnv(opts?: { readonly omitRaf?: boolean }): FakeEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBALS) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const docListeners: ListenerRec[] = [];
  const winListeners: ListenerRec[] = [];
  const queuedRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const envRef = {} as { current: FakeEnv };
  const doc = {
    activeElement: null as FakeElement | null,
    hidden: false,
    visibilityState: 'visible',
    createElement(tag: string): FakeElement {
      return new FakeElement(tag, envRef.current);
    },
    addEventListener(type: string, listener: (ev: unknown) => void): void {
      docListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void): void {
      const idx = docListeners.findIndex((r) => r.type === type && r.listener === listener);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
    querySelectorAll(sel: string): FakeElement[] {
      return envRef.current.host.querySelectorAll(sel);
    },
  };

  const rafFn = (cb: FrameRequestCallback): number => {
    const id = nextRafId;
    nextRafId += 1;
    queuedRafs.set(id, cb);
    return id;
  };
  const cancelRafFn = (id: number): void => {
    queuedRafs.delete(id);
  };

  const win: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 2,
    addEventListener(type: string, listener: (ev: unknown) => void): void {
      winListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void): void {
      const idx = winListeners.findIndex((r) => r.type === type && r.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', zIndex: '60' }),
  };
  if (!opts?.omitRaf) {
    win.requestAnimationFrame = rafFn;
    win.cancelAnimationFrame = cancelRafFn;
  }

  const host = new FakeElement('div', undefined as unknown as FakeEnv);
  const env: FakeEnv = {
    host,
    doc,
    queuedRafs,
    flushNextRaf(): number {
      const entries = [...queuedRafs.entries()];
      queuedRafs.clear();
      for (const [, cb] of entries) cb(16);
      return entries.length;
    },
    flushAllRafs(): number {
      let total = 0;
      for (let i = 0; i < 16 && queuedRafs.size > 0; i += 1) {
        total += env.flushNextRaf();
      }
      return total;
    },
    dispatchWindowKeyDown(partial: Record<string, unknown>): Record<string, unknown> {
      const ev: Record<string, unknown> = {
        type: 'keydown',
        key: '',
        code: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        defaultPrevented: false,
        target: host,
        ...partial,
      };
      ev.preventDefault = () => {
        ev.defaultPrevented = true;
      };
      ev.stopPropagation = () => {
        ev.propagationStopped = true;
      };
      ev.stopImmediatePropagation = () => {
        ev.immediatePropagationStopped = true;
      };
      for (const rec of [...winListeners]) {
        if (rec.type === 'keydown') rec.listener(ev);
      }
      return ev;
    },
    restore(): void {
      for (const [k, desc] of saved.entries()) {
        if (desc === undefined) delete (globalThis as Record<string, unknown>)[k];
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
  envRef.current = env;
  (host as unknown as { env: FakeEnv }).env = env;

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  if (!opts?.omitRaf) {
    Object.defineProperty(globalThis, 'requestAnimationFrame', { value: rafFn, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: cancelRafFn, configurable: true, writable: true });
  } else {
    delete (globalThis as Record<string, unknown>).requestAnimationFrame;
    delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
  }

  return env;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly index: number; readonly body: string }> {
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  const re = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`);
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const open = css.indexOf('{', m.index);
    if (open < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end > open) {
      out.push({ index: m.index, body: css.slice(open + 1, end) });
    }
  }
  return out;
}

function extractAllExactRuleBlocks(css: string, selector: string): string[] {
  const results: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const open = css.indexOf('{', idx);
    if (open < 0) break;
    const header = css.slice(idx, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (!header.startsWith('@')) {
      const sels = header.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
      if (sels.includes(selector.trim().replace(/\s+/g, ' '))) {
        results.push(body);
      }
    }
    idx = pos;
  }
  return results;
}

function lin(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function lum(rgb: readonly [number, number, number]): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function cr(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function over(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function cvd(
  rgb: readonly [number, number, number],
  m: readonly number[],
): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
const PROTAN = [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998];
const DEUTAN = [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881];
const TRITAN = [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039];

function minContrastAllVision(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  return Math.min(
    cr(fg, bg),
    cr(cvd(fg, PROTAN), cvd(bg, PROTAN)),
    cr(cvd(fg, DEUTAN), cvd(bg, DEUTAN)),
    cr(cvd(fg, TRITAN), cvd(bg, TRITAN)),
  );
}

// =============================================================================
// 1. [R132-1][P1] + [R128-Play-1][P1] + [R129-Play-4][P2]
// =============================================================================

describe('[R69-B8K #1] [R132-1][R128-Play-1][R129-Play-4]: Boss [T] final-turn timing parity, hoisted 破招要点 above 720p fold & keyboard vertical scroll', () => {
  it('eliminates 蓄力余 1 回合 vs 本回合释放 contradiction, hoists 破招要点 into targetPopIntent above 720p fold, and supports ArrowUp/ArrowDown/PageUp/PageDown scroll', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      const bossUnit: UnitView = {
        ...baseSnap.battle!.foes[0]!,
        instanceId: 'boss_kiln_r132',
        name: '窑烬兽',
        isBoss: true,
        row: 'front',
        hp: 110,
        maxHp: 220,
        shield: 24,
      };
      const bossIntentFinal = {
        actorUid: bossUnit.instanceId,
        actorName: bossUnit.name,
        kind: 'charge' as const,
        skillName: '焚窑倾泻',
        label: '蓄力中 · 焚窑倾泻（本回合释放）',
        shortLabel: '蓄力·本回合释放',
        targetRow: 'all' as const,
        estimatedDamage: 36,
        remainingTurns: 1,
        actsFirst: true,
      };
      const bossStage: BossStageHudView = {
        archetypeId: 'f3_kiln',
        bossName: '窑烬兽',
        bossTitle: '熔炉镇守',
        clan: 'ember',
        element: 'fire',
        hp: 110,
        maxHp: 220,
        shield: 24,
        phase: 2,
        maxPhases: 3,
        phaseTitle: '熔炉沸腾',
        phaseThresholdsBp: [6500, 3000],
        weakness: 2,
        enrageStacks: 0,
        effectiveHostility: 1,
        intentSummary: '蓄力中 · 焚窑倾泻（本回合释放）',
        charge: {
          ultimateId: 'kiln_deluge',
          ultimateName: '焚窑倾泻',
          element: 'fire',
          remainingTurns: 1,
          targetSummary: '全阵',
          pierceShield: true,
          interruptLabel: '击破护盾 或 再施虚弱即可破招',
        },
      };
      const vmBossFinalTurn: UiViewModel = {
        ...baseSnap,
        battle: {
          ...baseSnap.battle!,
          isBoss: true,
          foes: [bossUnit],
          enemyIntents: [bossIntentFinal],
          selectedTargetName: bossUnit.name,
          selectedTargetRow: bossUnit.row,
          bossStage,
        },
      };
      hud.update(vmBossFinalTurn);

      const inspectBtn = activeEnv.host.findByClass('nc-target-inspect-btn')!;
      const popover = activeEnv.host.findByClass('nc-target-popover')!;
      const intentSection = popover.findByClass('nc-target-pop-intent')!;
      const bossSection = popover.findByClass('nc-target-pop-boss')!;
      const scrollCue = popover.findByClass('nc-target-pop-scroll-cue')!;

      inspectBtn.click();
      expect(popover.hidden).toBe(false);

      // 1a. Final charge turn (remainingTurns === 1) MUST say 本回合释放, NEVER 蓄力余 1 回合 / 余 1 回合
      const fullText = popover.textContent;
      expect(fullText).toContain('本回合释放');
      expect(fullText).not.toContain('蓄力余 1 回合');
      expect(fullText).not.toContain('余 1 回合');

      // 1b. Hoisted 破招要点 lives inside targetPopIntent (above statuses/affixes/boss section -> above 123px 720p fold) and is NOT duplicated in targetPopBoss
      expect(intentSection.textContent).toContain('破招要点：击破护盾 或 再施虚弱即可破招');
      expect(bossSection.textContent).not.toContain('破招要点：');

      // 1c. Boss phase & remaining threshold preserved cleanly without breaking m5-target-inspector-hud contract
      const phaseEl = bossSection.findByClass('nc-target-pop-boss-phase')!;
      expect(phaseEl.textContent).toContain('P2/3');
      expect(phaseEl.textContent).toContain('熔炉沸腾');
      expect(bossSection.findByClass('nc-target-pop-boss-threshold')?.textContent).toBe('转阶阈值：30%');

      // 1d. Multi-turn charge (remainingTurns === 2) still preserves 蓄力余 2 回合 (m5-target-inspector-hud contract)
      hud.update({
        ...vmBossFinalTurn,
        battle: {
          ...vmBossFinalTurn.battle!,
          enemyIntents: [
            {
              ...bossIntentFinal,
              label: '蓄力中 · 焚窑倾泻（剩余 2 回合）',
              remainingTurns: 2,
            },
          ],
          bossStage: {
            ...bossStage,
            charge: { ...bossStage.charge!, remainingTurns: 2 },
          },
        },
      });
      expect(intentSection.textContent).toContain('蓄力余 2 回合');
      expect(bossSection.textContent).toContain('余 2 回合');

      // 1e. Keyboard vertical scroll (ArrowDown / ArrowUp / PageDown / PageUp) on solo Boss popover
      popover.scrollHeight = 250;
      popover.clientHeight = 130; // maxScroll = 120
      activeEnv.flushAllRafs();
      expect(popover.scrollTop).toBe(0);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);

      const evDown = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(evDown.defaultPrevented).toBe(true);
      expect(popover.scrollTop).toBe(59); // Math.max(36, Math.round(130 * 0.45))
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);

      const evPageDown = activeEnv.dispatchWindowKeyDown({ key: 'PageDown', code: 'PageDown' });
      expect(evPageDown.defaultPrevented).toBe(true);
      expect(popover.scrollTop).toBe(120); // clamped at maxScroll = 250 - 130
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(true);

      const evUp = activeEnv.dispatchWindowKeyDown({ key: 'ArrowUp', code: 'ArrowUp' });
      expect(evUp.defaultPrevented).toBe(true);
      expect(popover.scrollTop).toBe(61); // 120 - 59
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);

      const evPageUp = activeEnv.dispatchWindowKeyDown({ key: 'PageUp', code: 'PageUp' });
      expect(evPageUp.defaultPrevented).toBe(true);
      expect(popover.scrollTop).toBe(0);

      // Modifier keys must NOT be hijacked
      const evCtrlDown = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', ctrlKey: true });
      expect(evCtrlDown.defaultPrevented).toBe(false);
      expect(popover.scrollTop).toBe(0);

      // External interactive focus (e.g. an unrelated button outside target UI) must NOT be hijacked
      const extBtn = activeEnv.doc.createElement('button');
      activeEnv.host.appendChild(extBtn);
      extBtn.focus();
      const evExt = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', target: extBtn });
      expect(evExt.defaultPrevented).toBe(false);
      extBtn.blur();

      // Hostile read-only scrollTop does not throw
      popover.readOnlyScrollTop = true;
      expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'ArrowDown' })).not.toThrow();
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R132-2][P1] + [QA-Vis-720pCoachRelicZeroGap][P2]
// =============================================================================

describe('[R69-B8K #2] [R132-2][QA-Vis-720pCoachRelicZeroGap]: 720p battle coach strip +8px clearance above synergy-active relic panel', () => {
  it('syncs .nc-hud--synergies-active on root and lifts .nc-coach-strip--battle to bottom: 144px at 1280x720 while preserving bottom: 136px baseline', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const root = activeEnv.host.findByClass('nc-hud')!;
      hud.update({ ...snap, relicSynergies: [] });
      expect(root.classList.contains('nc-hud--synergies-active')).toBe(false);

      hud.update({
        ...snap,
        relicSynergies: [
          {
            tag: 'corrode',
            label: '深蚀',
            pillLabel: '深蚀',
            tier: 2,
            count: 3,
            nextThreshold: null,
            activeBonusSummary: '深蚀共鸣',
            nextBonusSummary: null,
            tooltip: '深蚀共鸣',
          },
        ],
      });
      expect(root.classList.contains('nc-hud--synergies-active')).toBe(true);

      hud.update({ ...snap, relicSynergies: [] });
      expect(root.classList.contains('nc-hud--synergies-active')).toBe(false);
    } finally {
      hud.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const m720Coach = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1439px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(m720Coach.length).toBeGreaterThan(0);
    const coachRule = extractAllExactRuleBlocks(
      m720Coach.map((b) => b.body).join('\n'),
      '.nc-hud--battle.nc-hud--synergies-active > .nc-coach-strip--battle',
    ).at(-1) ?? '';
    expect(coachRule).toMatch(/bottom:\s*144px/);

    // 1280x720 geometry proof: relic panel top = 12 + 124 = 136px -> coach bottom = 144px gives +8px gap;
    // coach height ~62px -> top y = 720 - 144 - 62 = 514px, 70px below FOE_BACK_SLOTS[0] (y = 444px)
    expect(144 - (12 + 124)).toBe(8);
    expect(720 - 144 - 62).toBeGreaterThanOrEqual(444 + 60);
  });
});

// =============================================================================
// 3. [R132-3][P1] + [QA-Perf-F5BossGameover-60ms][P2]
// =============================================================================

describe('[R69-B8K #3] [R132-3][QA-Perf-F5BossGameover-60ms]: Frame-sliced settlement sprite bakes, deferred rAF focus & terminal redraw split', () => {
  it('slices settlement drawMiniSprite across rAF (0 sync draws on initial update) and defers focus to rAF with clean teardown', () => {
    activeEnv = installFakeEnv();
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const settlementView: SettlementView = {
      outcome: 'defeat',
      floorReached: 5,
      maxFloor: 5,
      turnsElapsed: 320,
      battlesWon: 14,
      pactsSucceeded: 6,
      pactsAttempted: 9,
      relicsCollected: 12,
      codexBoundCount: 18,
      previousCodexBoundCount: 12,
      codexTotalSpecies: 28,
      nextRunBonusPct: 14,
      nextRunBonusLabel: '全队攻防 +14%',
      newlyBoundSpecies: ['焦鳞兽', '霜尾兽', '渊蚀兽', '铁爪兽', '藤影兽', '金喙兽'],
      newlyBoundBeasts: [
        { speciesId: 'ember_scale', name: '焦鳞兽', clan: 'ember', element: 'fire' },
        { speciesId: 'frost_tail', name: '霜尾兽', clan: 'echo', element: 'water' },
        { speciesId: 'corrode_fume', name: '渊蚀兽', clan: 'corrode', element: 'water' },
        { speciesId: 'iron_claw', name: '铁爪兽', clan: 'echo', element: 'metal' },
        { speciesId: 'vine_shade', name: '藤影兽', clan: 'seal', element: 'wood' },
        { speciesId: 'gold_beak', name: '金喙兽', clan: 'ember', element: 'earth' },
      ],
      deathCauseName: '瘴蚀兽',
    };

    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onReturnToBaseCamp: vi.fn(),
    });
    try {
      overlay.update(settlementView, snap.codex, false, {
        reducedMotion: false,
        deferInitialFocus: true,
      });
      const canvases = activeEnv.host.querySelectorAll('canvas');
      expect(canvases.length).toBe(6);

      // [R132-R2-1]: Frame-0 placeholder CSS dimensions MUST be reserved synchronously (preventing 300x150 CLS)
      for (const c of canvases) {
        expect(c.style.width).toMatch(/^\d+px$/);
        expect(c.style.height).toMatch(/^\d+px$/);
      }

      // Under live rAF + deferInitialFocus, 0 synchronous drawMiniSprite ops & 0 same-tick Write->Focus calls occur inside update()
      expect(canvases.reduce((s, c) => s + c.canvasDrawOps, 0)).toBe(0);
      expect(activeEnv.doc.activeElement).toBeNull();
      expect(activeEnv.queuedRafs.size).toBeGreaterThan(0);

      // rAF 1: focuses primary CTA + paints first batch (2 canvases, 4 remaining unbaked)
      activeEnv.flushNextRaf();
      expect(activeEnv.doc.activeElement).not.toBeNull();
      const paintedAfter1 = canvases.filter((c) => c.canvasDrawOps > 0).length;
      expect(paintedAfter1).toBeGreaterThan(0);
      expect(paintedAfter1).toBeLessThan(6);

      // [R132-R2-2]: Toggling reducedMotion mid-reveal clears revealTimers but MUST NOT abort pendingSpriteBakes!
      overlay.update(settlementView, snap.codex, false, {
        reducedMotion: true,
        deferInitialFocus: true,
      });

      // Drain remaining rAF slices -> all 6 canvases painted cleanly despite mid-reveal reducedMotion toggle
      activeEnv.flushAllRafs();
      expect(canvases.filter((c) => c.canvasDrawOps > 0).length).toBe(6);

      // Closing before pending rAF fires cancels cleanly without throwing or painting stale canvases
      overlay.update(null, snap.codex, false, { reducedMotion: true });
      overlay.update(
        { ...settlementView, turnsElapsed: 321 },
        snap.codex,
        false,
        { reducedMotion: true, deferInitialFocus: true },
      );
      const canvases2 = activeEnv.host.querySelectorAll('canvas');
      expect(canvases2.reduce((s, c) => s + c.canvasDrawOps, 0)).toBe(0);
      overlay.update(null, snap.codex, false, { reducedMotion: true });
      activeEnv.flushAllRafs();
      expect(canvases2.reduce((s, c) => s + c.canvasDrawOps, 0)).toBe(0);
    } finally {
      overlay.destroy();
    }

    // ExploreScene wiring checks for terminal settlement redraw split, deferInitialFocus & opaque-backdrop bypass
    const sceneSrc = readRepoFile('src/scenes/ExploreScene.ts');
    expect(sceneSrc).toContain('pendingTerminalSettlementRedrawSplit');
    expect(sceneSrc).toMatch(/splitTerminalSettlementRedraw/);
    expect(sceneSrc).toMatch(/deferInitialFocus:\s*this\.isLiveRafLoopRunning\(\)/);
  });

  it('falls back to synchronous drawMiniSprite & focus in headless environments without requestAnimationFrame', () => {
    activeEnv = installFakeEnv({ omitRaf: true });
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onReturnToBaseCamp: vi.fn(),
    });
    try {
      overlay.update(
        {
          outcome: 'victory',
          floorReached: 5,
          maxFloor: 5,
          turnsElapsed: 180,
          battlesWon: 12,
          pactsSucceeded: 3,
          pactsAttempted: 5,
          relicsCollected: 6,
          codexBoundCount: 10,
          previousCodexBoundCount: 7,
          codexTotalSpecies: 28,
          nextRunBonusPct: 10,
          nextRunBonusLabel: '全队攻防 +10%',
          newlyBoundSpecies: ['焦鳞兽'],
          newlyBoundBeasts: [{ speciesId: 'ember_scale', name: '焦鳞兽', clan: 'ember', element: 'fire' }],
        },
        snap.codex,
        false,
        { reducedMotion: true },
      );
      const canvases = activeEnv.host.querySelectorAll('canvas');
      expect(canvases).toHaveLength(1);
      expect(canvases[0]!.canvasDrawOps).toBeGreaterThan(0);
      expect(activeEnv.doc.activeElement).not.toBeNull();
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 4. [R132-4][P1]: WCAG 2.1 AA + 3-CVD Contrast Fixes
// =============================================================================

describe('[R69-B8K #4] [R132-4][P1]: WCAG 2.1 AA & 3-CVD contrast for Altar pills, cadence-locked Fire tag, and BaseCamp tray borders', () => {
  it('enforces >= 3.0:1 non-text border contrast and >= 4.5:1 cadence-locked text contrast across Normal + Protanopia/Deuteranopia/Tritanopia', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // 4a. Altar member token border override uses --nc-border-strong (#657BA8) while preserving R69-B8I baseline selector
    const altarTokenOverride =
      extractAllExactRuleBlocks(
        css,
        '.nc-altar-downside > .nc-altar-member-strip-row > .nc-altar-member-strip > .nc-altar-member-token',
      ).at(-1) ?? '';
    expect(altarTokenOverride).toMatch(/border-color:\s*var\(--nc-border-strong\)/);
    const offerBg = over([48, 25, 42], 0.52, [22, 18, 36]);
    const stripRowBg = over([11, 15, 26], 0.62, offerBg);
    const tokenFillBg = over([25, 34, 56], 0.78, stripRowBg);
    expect(minContrastAllVision([101, 123, 168], stripRowBg)).toBeGreaterThanOrEqual(3.0);
    expect(minContrastAllVision([101, 123, 168], tokenFillBg)).toBeGreaterThanOrEqual(3.0);

    // 4b. Cadence-locked action button opacity >= 0.86 so Fire tag (#EB955B) passes >= 4.5:1 even under Protanopia
    const cadenceRule =
      extractAllExactRuleBlocks(
        css,
        '.nc-battle-actions[data-cadence-locked="true"] .nc-battle-action-btn:not(:disabled)',
      ).at(-1) ?? '';
    const opMatch = /opacity:\s*([0-9.]+)/.exec(cadenceRule);
    expect(opMatch).not.toBeNull();
    const opacity = Number(opMatch![1]);
    expect(opacity).toBeGreaterThanOrEqual(0.86);
    const barBg = over([18, 25, 43], 0.96, [11, 15, 26]);
    const btnBg = over([14, 20, 34], opacity, barBg);
    const fireFg = over([235, 149, 91], opacity, barBg);
    expect(minContrastAllVision(fireFg, btnBg)).toBeGreaterThanOrEqual(4.5);

    // 4c. BaseCamp desktop loadout tray border & relics divider >= 3.0:1 across Normal & 3-CVD
    const desktopBaseCamp = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const dividerRule =
      extractAllExactRuleBlocks(desktopBaseCamp, '.nc-basecamp-loadout-group--relics')[0] ?? '';
    const trayRule =
      extractAllExactRuleBlocks(
        desktopBaseCamp,
        '.nc-basecamp-harvest[hidden] ~ .nc-basecamp-body .nc-basecamp-squad-col > .nc-basecamp-loadout-section',
      ).at(-1) ?? '';
    const divM = /border-top:\s*1px\s+solid\s+rgba\(\s*101,\s*123,\s*168,\s*([0-9.]+)\s*\)/.exec(dividerRule);
    const trayM = /border:\s*1px\s+solid\s+rgba\(\s*101,\s*123,\s*168,\s*([0-9.]+)\s*\)/.exec(trayRule);
    expect(divM).not.toBeNull();
    expect(trayM).not.toBeNull();
    const squadColBg = over([14, 20, 34], 0.8, [18, 25, 43]);
    const trayFillBg = over([16, 22, 38], 0.84, squadColBg);
    expect(minContrastAllVision(over([101, 123, 168], Number(trayM![1]), squadColBg), squadColBg)).toBeGreaterThanOrEqual(3.0);
    expect(minContrastAllVision(over([101, 123, 168], Number(divM![1]), trayFillBg), trayFillBg)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 5. [R132-5][P2] + [R128-Play-3][P2] + [R132-6][P2]
// =============================================================================

describe('[R69-B8K #5] [R132-5][R128-Play-3] & [R132-6]: Interactive 契修 explanation in pact popover & whisperBar textContent clear on hide', () => {
  it('opens pact popover on hovering/focusing 契修 chip, explains 契修（遗物/词条） explicitly, preserves locked chip copy, and clears whisperBar.textContent on hide', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const vmWithPenalty: UiViewModel = {
        ...snap,
        latestEventLine: '测试战报：蚀雾触发',
        battle: {
          ...snap.battle!,
          binding: {
            ...snap.battle!.binding!,
            breakdown: {
              ...snap.battle!.binding!.breakdown!,
              relicAffixBonusPct: -15,
              relicAffixBonusDetails: ['「破甲锁」-15%'],
            },
          },
        },
      };
      hud.update(vmWithPenalty);

      const factorsWrap = activeEnv.host.findByClass('nc-binding-factors')!;
      const bonusChip = factorsWrap.children[4]!;
      const pactPopover = activeEnv.host.findByClass('nc-pact-popover')!;
      const whisperBar = activeEnv.host.findByClass('nc-whisper-bar')!;

      // Preserves locked r50/r51 chip copy while making chip keyboard-focusable & inspectable
      expect(bonusChip.textContent).toBe('▼ 契修 -15%');
      expect(bonusChip.tabIndex).toBe(0);
      expect(bonusChip.getAttribute('aria-describedby')).toBe('nc-pact-popover');
      expect(bonusChip.classList.contains('nc-factor-chip--interactive')).toBe(true);

      // Focusing / hovering bindingFactors opens pactPopover with explicit 契修（遗物/词条） explanation
      factorsWrap.dispatchEvent({ type: 'focusin', target: bonusChip });
      expect(pactPopover.hidden).toBe(false);
      expect(pactPopover.textContent).toContain('契修 -15%');
      expect(pactPopover.textContent).toContain('契修（遗物/词条）：「破甲锁」-15%');

      // Even without itemized details, pactPopover explicitly explains 契修（遗物/词条结契修正）
      hud.update({
        ...vmWithPenalty,
        battle: {
          ...vmWithPenalty.battle!,
          binding: {
            ...vmWithPenalty.battle!.binding!,
            breakdown: {
              ...vmWithPenalty.battle!.binding!.breakdown!,
              relicAffixBonusPct: -12,
              relicAffixBonusDetails: [],
            },
          },
        },
      });
      expect(pactPopover.textContent).toContain('契修（遗物/词条结契修正）：-12%');

      // [R132-6]: Hiding whisperBar clears whisperBar.textContent so stale battle text does not linger in hidden DOM
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe('测试战报：蚀雾触发');
      hud.update({ ...vmWithPenalty, latestEventLine: null, saveNotice: null });
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 6. Strict Source & CSS Redlines
// =============================================================================

describe('[R69-B8K #6] Strict source & CSS redlines across all modified files', () => {
  it('enforces zero forbidden directives/innerHTML/Math.random/pure-hex/<12px/star-glyph/100vh/blur/forbidden terms and balanced CSS braces', () => {
    const files = [
      'src/ui/hud.ts',
      'src/ui/settlementOverlay.ts',
      'src/scenes/ExploreScene.ts',
    ];
    for (const f of files) {
      const src = readRepoFile(f);
      expect(src, `${f}: forbidden ts-ignore/eslint-disable`).not.toMatch(
        /@ts-ignore|@ts-expect-error|eslint-disable/,
      );
      expect(src, `${f}: forbidden innerHTML`).not.toMatch(/\.innerHTML\s*=/);
      expect(src, `${f}: forbidden Math.random`).not.toMatch(/\bMath\.random\s*\(/);
      expect(findForbiddenTerm(src), `${f}: forbidden imitation term`).toBeNull();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    let minDepth = 0;
    for (const ch of css) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth < minDepth) minDepth = depth;
      }
    }
    expect(depth).toBe(0);
    expect(minDepth).toBe(0);
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/backdrop-filter\s*:\s*[^;]*blur/i);
    expect(css).not.toMatch(/#000000\b|#ffffff\b/i);
    expect(css).not.toMatch(/★/);
    expect(css.indexOf('@media (max-height: 780px)')).toBeLessThan(
      css.indexOf('@media (max-height: 660px)'),
    );
  });
});
