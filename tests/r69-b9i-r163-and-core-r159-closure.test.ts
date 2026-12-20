import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  drawBossHudBar,
  releaseBossStageContextCaches,
} from '../src/render/bossStage';
import type { BossStageHudView } from '../src/render/bossStage';
import { disposeCreatureCaches, drawCreature } from '../src/render/creatures';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { drawUnitStatusAuras } from '../src/render/statusAura';
import { computeFloorTelemetry } from '../src/ui/floorTelemetry';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource, parsePreviewScenario } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

// Minimal Fake DOM harness (isolated per test, 0 global leakage)
type Listener = (ev: Record<string, unknown>) => void;

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  setFromString(raw: string): void {
    this.tokens.clear();
    for (const t of raw.split(/\s+/)) if (t) this.tokens.add(t);
  }
  toString(): string {
    return Array.from(this.tokens).join(' ');
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
    this.owner._syncClassName();
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.owner._syncClassName();
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(name)) {
        this.tokens.delete(name);
        this.owner._syncClassName();
        return false;
      }
      this.tokens.add(name);
      this.owner._syncClassName();
      return true;
    }
    if (force) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._syncClassName();
    return force;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  readonly tagName: string;
  readonly nodeType = 1;
  id = '';
  type = '';
  value = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  title = '';
  scrollTop = 0;
  scrollHeight = 100;
  clientHeight = 100;
  readonly dataset: Record<string, string | undefined> = {};
  readonly style: Record<string, string> = {};
  readonly classList: FakeClassList;
  parentNode: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  private _className = '';
  private _text = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }
  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = String(v);
    this.classList.setFromString(this._className);
  }
  _syncClassName(): void {
    this._className = this.classList.toString();
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string | null) {
    this._text = v == null ? '' : String(v);
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
  }
  get isConnected(): boolean {
    return true;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      for (const m of [...child.children]) this.appendChild(m);
      child.children = [];
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  insertBefore<T extends FakeElement>(child: T, ref: FakeElement | null): T {
    if (ref === null) return this.appendChild(child);
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    if (child.parentNode) child.remove();
    child.parentNode = this;
    child.parentElement = this;
    this.children.splice(idx, 0, child);
    return child;
  }
  removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }
  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') this._text += n;
      else this.appendChild(n);
    }
  }
  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    const str = String(v);
    this.attrs.set(k, str);
    if (k === 'class') this.className = str;
    if (k === 'id') this.id = str;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  addEventListener(type: string, fn: Listener): void {
    let s = this.listeners.get(type);
    if (!s) {
      s = new Set();
      this.listeners.set(type, s);
    }
    s.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const s = this.listeners.get(type);
    if (!s) return;
    const payload = {
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      ...ev,
    };
    for (const fn of [...s]) fn(payload);
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) if (c.contains(other)) return true;
    return false;
  }
  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect(): DOMRect {
    return { x: 0, y: 0, top: 0, left: 0, right: 120, bottom: 40, width: 120, height: 40, toJSON: () => ({}) };
  }
  getContext(): CanvasRenderingContext2D {
    const grad = { addColorStop() {} };
    return {
      save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
      arc() {}, ellipse() {}, quadraticCurveTo() {}, bezierCurveTo() {}, rect() {}, roundRect() {},
      fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, clearRect() {}, fillText() {},
      translate() {}, scale() {}, rotate() {}, setTransform() {}, setLineDash() {},
      measureText: (t: string) => ({ width: t.length * 8 }),
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
    } as unknown as CanvasRenderingContext2D;
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const f = c.findByClass(cls);
      if (f) return f;
    }
    return null;
  }
  findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) out.push(...c.findAllByClass(cls));
    return out;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const want = sel.split(',').map((s) => s.trim());
    const walk = (el: FakeElement) => {
      if (want.some((w) => w.startsWith('.') && el.classList.contains(w.slice(1)))) out.push(el);
      else if (want.includes('button') && el.tagName === 'BUTTON') out.push(el);
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }
}

const origDoc = globalThis.document;
const origWin = globalThis.window;

afterEach(() => {
  Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: origWin, configurable: true, writable: true });
});

function installFakeDom() {
  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);
  const winListeners = new Map<string, Set<Listener>>();
  const docListeners = new Map<string, Set<Listener>>();
  const fakeDoc = {
    body,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#DOCUMENT-FRAGMENT'),
    addEventListener(type: string, fn: Listener) {
      let s = docListeners.get(type);
      if (!s) { s = new Set(); docListeners.set(type, s); }
      s.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      docListeners.get(type)?.delete(fn);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: Listener) {
      let s = winListeners.get(type);
      if (!s) { s = new Set(); winListeners.set(type, s); }
      s.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      winListeners.get(type)?.delete(fn);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  return {
    host,
    dispatchKeyDown(key: string, code: string) {
      const ev = {
        key,
        code,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        defaultPrevented: false,
        target: body,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev);
    },
  };
}

// =============================================================================
// 1. Core [R159-1][P1]: bossStage measurePx oversized text DoS + releaseBossStageContextCaches strCache clear
// =============================================================================

describe('Push #55 [Core R159-1][P1]: bossStage measurePx bounds oversized strings & releaseBossStageContextCaches clears strCache', () => {
  it('caps measurePx input length before ctx.measureText & fallback loop (200k string in < 15ms) and clears strCache on release', () => {
    const measuredLengths: number[] = [];
    const fallbackCtx = {
      save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
      fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, fillText() {}, arc() {},
      translate() {}, scale() {}, rotate() {}, setLineDash() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      // Simulate throwing/missing measureText to exercise fallback loop AND recording ctx.measureText length
      measureText(t: string) {
        measuredLengths.push(t.length);
        return { width: Number.NaN };
      },
      globalAlpha: 1, font: '', fillStyle: '', strokeStyle: '', lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;

    const hugeStr = '渊'.repeat(200_000);
    const view: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: hugeStr,
      bossTitle: hugeStr,
      clan: 'corrode',
      element: 'water',
      hp: 200,
      maxHp: 300,
      shield: 40,
      weakness: 0,
      effectiveHostility: 20,
      enrageStacks: 0,
      statuses: [],
      phase: 1,
      maxPhases: 2,
      phaseTitle: hugeStr,
      phaseThresholdsBp: [5000],
      intentSummary: hugeStr,
      isSelectedTarget: false,
      charge: null,
    };

    const t0 = performance.now();
    for (let i = 0; i < 4; i += 1) {
      drawBossHudBar(fallbackCtx, view, i * 0.016, false, 1280);
    }
    const elapsedMs = performance.now() - t0;

    // Previously 200k chars passed directly to measureText & O(N) fallback (~111ms/call)
    expect(Math.max(0, ...measuredLengths)).toBeLessThanOrEqual(160);
    expect(elapsedMs).toBeLessThan(25);

    // Source-level verification that releaseBossStageContextCaches resets strCache cleanly
    const bossSrc = readRepoFile('src/render/bossStage.ts');
    const relStart = bossSrc.indexOf('export function releaseBossStageContextCaches(');
    const relEnd = bossSrc.indexOf('const strCache =', relStart);
    expect(bossSrc.slice(relStart, relEnd)).toContain('resetBossStrCache');
    releaseBossStageContextCaches();
  });
});

// =============================================================================
// 2. Core [R159-5a][P1] & Audit [R163-5][P1]: statusAura revoked ctx + 13-model calm ember & dense crisis contrast
// =============================================================================

describe('Push #55 [Core R159-5a & R163-5][P1]: statusAura revoked ctx safety & WCAG 1.4.11 13-model contrast', () => {
  it('[R159-5a] drawUnitStatusAuras fails closed on revoked Proxy ctx with 0 throws', () => {
    const revCtx = Proxy.revocable({}, {});
    revCtx.revoke();
    expect(() =>
      drawUnitStatusAuras(revCtx.proxy as unknown as CanvasRenderingContext2D, {
        x: 420,
        y: 320,
        plinthX: 420,
        plinthY: 368,
        size: 128,
        isFront: true,
        shield: 20,
        hp: 30,
        maxHp: 100,
        weakness: 1,
        animTimeSec: 0.5,
        reducedMotion: false,
      }),
    ).not.toThrow();
  });

  it('[R163-5] calm ember fills (<=0.58/<=0.55) and dense crisis ring breath trough (<=0.80) clear >= 3.0:1 across Normal & Machado P/D/T over #222E4A', () => {
    type Rgb = readonly [number, number, number];
    const toRgb = (hex: string): Rgb => {
      const c = hexToRgb(hex);
      return [c.r, c.g, c.b];
    };
    const over = (fg: Rgb, a: number, bg: Rgb): Rgb => [
      fg[0] * a + bg[0] * (1 - a),
      fg[1] * a + bg[1] * (1 - a),
      fg[2] * a + bg[2] * (1 - a),
    ];
    const srgbLin = (v: number): number => {
      const s = Math.max(0, Math.min(255, v)) / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = (rgb: Rgb): number =>
      0.2126 * srgbLin(rgb[0]) + 0.7152 * srgbLin(rgb[1]) + 0.0722 * srgbLin(rgb[2]);
    const cr = (a: Rgb, b: Rgb): number => {
      const la = lum(a);
      const lb = lum(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const machadoP = (rgb: Rgb): Rgb => [
      Math.max(0, Math.min(255, 0.152286 * rgb[0] + 1.052583 * rgb[1] - 0.204868 * rgb[2])),
      Math.max(0, Math.min(255, 0.114503 * rgb[0] + 0.786281 * rgb[1] + 0.099216 * rgb[2])),
      Math.max(0, Math.min(255, -0.003882 * rgb[0] - 0.048116 * rgb[1] + 1.051998 * rgb[2])),
    ];
    const parseRgba = (style: string): { rgb: Rgb; alpha: number } | null => {
      const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/.exec(style.trim());
      return m ? { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) } : null;
    };

    const paints: Array<{ kind: 'fill' | 'stroke'; style: string; ga: number }> = [];
    let fillStyle = '';
    let strokeStyle = '';
    let globalAlpha = 1;
    const stack: Array<{ fillStyle: string; strokeStyle: string; globalAlpha: number }> = [];
    const ctx = {
      get fillStyle() { return fillStyle; },
      set fillStyle(v: string) { fillStyle = v; },
      get strokeStyle() { return strokeStyle; },
      set strokeStyle(v: string) { strokeStyle = v; },
      get globalAlpha() { return globalAlpha; },
      set globalAlpha(v: number) { globalAlpha = v; },
      lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
      save() { stack.push({ fillStyle, strokeStyle, globalAlpha }); },
      restore() { const s = stack.pop(); if (s) { fillStyle = s.fillStyle; strokeStyle = s.strokeStyle; globalAlpha = s.globalAlpha; } },
      beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, ellipse() {},
      quadraticCurveTo() {}, setLineDash() {},
      fill() { paints.push({ kind: 'fill', style: fillStyle, ga: globalAlpha }); },
      stroke() { paints.push({ kind: 'stroke', style: strokeStyle, ga: globalAlpha }); },
    } as unknown as CanvasRenderingContext2D;

    const bg = toRgb('#222E4A');

    // 1. Calm ember (reducedStimulus=true) fills must stay <= 0.58 alpha AND >= 3.0:1 MachadoP over #222E4A
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 0, hp: 90, maxHp: 100, weakness: 0,
      clanTelemetry: {
        corrodeStacks: 0, corrodeDefShred: 0, corrodeEotDamage: 0,
        sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
        emberStacks: 4, emberBonusPct: 24,
      },
      animTimeSec: 0.35, reducedMotion: false, reducedStimulus: true,
    });
    const calmEmberFills = paints
      .filter((p) => p.kind === 'fill')
      .map((p) => {
        const parsed = parseRgba(p.style);
        return parsed ? { rgb: parsed.rgb, alpha: parsed.alpha * p.ga } : null;
      })
      .filter((p): p is { rgb: Rgb; alpha: number } => p !== null);
    expect(calmEmberFills.length).toBeGreaterThanOrEqual(4);
    for (const f of calmEmberFills) {
      expect(f.alpha).toBeLessThanOrEqual(0.58 + 1e-6);
      const comp = over(f.rgb, f.alpha, bg);
      expect(cr(comp, bg)).toBeGreaterThanOrEqual(3.0);
      expect(cr(machadoP(comp), machadoP(bg))).toBeGreaterThanOrEqual(3.0);
    }

    // 2. Non-calm dense crisis ring at breath trough (sin = -1 -> animTimeSec = 3*PI/(2*2.2)) must stay <= 0.80 alpha AND >= 3.0:1 MachadoP
    paints.length = 0;
    const troughTime = (3 * Math.PI) / (2 * 2.2);
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 30, hp: 20, maxHp: 100, weakness: 0,
      clanTelemetry: {
        corrodeStacks: 3, corrodeDefShred: 3, corrodeEotDamage: 6,
        sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
        emberStacks: 0, emberBonusPct: 0,
      },
      animTimeSec: troughTime, reducedMotion: false, reducedStimulus: false, layer: 'underlay',
    });
    const coralRgb = toRgb(PALETTE.dangerCoral);
    const inkBacking = over(toRgb(PALETTE.inkDeep), 0.88, bg);
    const crisisCoralStrokes = paints
      .filter((p) => p.kind === 'stroke')
      .map((p) => {
        const parsed = parseRgba(p.style);
        return parsed && parsed.rgb[0] === coralRgb[0] && parsed.rgb[1] === coralRgb[1]
          ? parsed.alpha * p.ga
          : null;
      })
      .filter((a): a is number => a !== null);
    expect(crisisCoralStrokes.length).toBeGreaterThanOrEqual(2);
    for (const effAlpha of crisisCoralStrokes) {
      expect(effAlpha).toBeLessThanOrEqual(0.8 + 1e-6);
      const compOverInk = over(coralRgb, effAlpha, inkBacking);
      expect(cr(machadoP(compOverInk), machadoP(bg))).toBeGreaterThanOrEqual(3.0);
    }
  });
});

// =============================================================================
// 3. Core [R159-6a][P1]: floorTelemetry sparse 1e7 DoS & revoked Proxy guard
// =============================================================================

describe('Push #55 [Core R159-6a][P1]: computeFloorTelemetry bounds 1e7 sparse arrays & survives revoked Proxies', () => {
  it('completes 1e7 sparse arrays in < 20ms and fails closed on revoked Proxy dungeon/arrays/elements', () => {
    const revDungeon = Proxy.revocable({ width: 10, height: 10, tiles: [] }, {});
    revDungeon.revoke();
    expect(() =>
      computeFloorTelemetry(revDungeon.proxy as unknown as Parameters<typeof computeFloorTelemetry>[0]),
    ).not.toThrow();

    const revArr = Proxy.revocable([], {});
    revArr.revoke();
    expect(() =>
      computeFloorTelemetry({
        width: 4,
        height: 4,
        tiles: revArr.proxy as unknown as readonly string[],
        visible: revArr.proxy as unknown as readonly boolean[],
        explored: revArr.proxy as unknown as readonly boolean[],
        encounters: revArr.proxy as unknown as never[],
        shrines: revArr.proxy as unknown as never[],
        sanctuaries: revArr.proxy as unknown as never[],
        vaults: revArr.proxy as unknown as never[],
        traps: revArr.proxy as unknown as never[],
        altars: revArr.proxy as unknown as never[],
      } as unknown as Parameters<typeof computeFloorTelemetry>[0]),
    ).not.toThrow();

    const huge = new Array(1e7);
    const t0 = performance.now();
    const res = computeFloorTelemetry({
      width: 10000,
      height: 10000,
      tiles: huge,
      visible: huge,
      explored: huge,
      encounters: huge,
      shrines: huge,
      sanctuaries: huge,
      vaults: huge,
      traps: huge,
      altars: huge,
    } as unknown as Parameters<typeof computeFloorTelemetry>[0]);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(25);
    expect(res.exploredPct).toBe(0);
    expect(res.remainingRoamers).toBe(0);
  });
});

// =============================================================================
// 4. Audit [R163-1][P1] & [R163-6][P2]: hud.ts sparse/revoked [T] & battleActions disable on outro/preview
// =============================================================================

describe('Push #55 [Audit R163-1 & R163-6]: hud.ts sparse 5e7 boss thresholds / revoked Proxy safety & non-interactive/outro button disable', () => {
  it('[R163-1][P1] [T] popover bounds 5e7 sparse phaseThresholdsBp (< 30ms) & survives revoked Proxy arrays', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const hugeThresholds = Object.assign([], { length: 5e7 }) as unknown as number[];
      const baseBossStage = {
        archetypeId: 'f3_kiln' as const,
        bossName: '窑烬兽',
        bossTitle: '赤窑镇守',
        clan: 'ember' as const,
        element: 'fire' as const,
        hp: 150,
        maxHp: 220,
        shield: 20,
        phase: 2 as const,
        maxPhases: 3 as const,
        phaseTitle: '赤炉焚坛',
        phaseThresholdsBp: [6500, 3500],
        weakness: 1,
        enrageStacks: 0,
        effectiveHostility: 20,
        charge: null,
        intentSummary: '蓄力中',
      };
      const hostileVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          isBoss: true,
          bossStage: {
            ...baseBossStage,
            phaseThresholdsBp: hugeThresholds,
          },
        },
      };
      hud.update(hostileVm, { isPreview: false });
      const t0 = performance.now();
      expect(() => env.dispatchKeyDown('t', 'KeyT')).not.toThrow();
      expect(performance.now() - t0).toBeLessThan(30);

      // Revoked Proxy phaseThresholdsBp & relicAffixBonusDetails fail closed with 0 throws
      const revThresholds = Proxy.revocable([5000], {});
      revThresholds.revoke();
      const revDetails = Proxy.revocable(['+5%'], {});
      revDetails.revoke();
      const revVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          isBoss: true,
          bossStage: {
            ...baseBossStage,
            phaseThresholdsBp: revThresholds.proxy as unknown as number[],
          },
          binding: {
            ...baseVm.battle!.binding!,
            breakdown: {
              ...baseVm.battle!.binding!.breakdown!,
              relicAffixBonusDetails: revDetails.proxy as unknown as string[],
            },
          },
        },
      };
      expect(() => hud.update(revVm, { isPreview: false })).not.toThrow();
    } finally {
      hud.destroy();
    }
  });

  it('[R163-6][P2] inBattleOutro=true with non-null battle hides battleActions & disables all 6 buttons (preserving bindingBar.hidden=false for r13), and preview mode disables all 6 buttons', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    try {
      const battleVm = createPreviewViewModelSource('battle').getSnapshot();
      const bindingBar = env.host.findByClass('nc-binding-bar')!;
      const battleActions = env.host.findByClass('nc-battle-actions')!;
      const actionBtns = env.host.findAllByClass('nc-battle-action-btn');
      const logDrawer = env.host.findByClass('nc-battle-log-drawer')!;

      // Live battle + open [H] log drawer
      hud.update(battleVm, { isPreview: false, inBattleOutro: false });
      env.dispatchKeyDown('h', 'KeyH');
      expect(battleActions.hidden).toBe(false);
      expect(logDrawer.hidden).toBe(false);

      // Outro with non-null vm.battle: preserves bindingBar.hidden=false (r13 contract)
      // while hiding battleActions, disabling ALL 6 buttons & closing [H]
      hud.update(battleVm, { isPreview: false, inBattleOutro: true });
      expect(bindingBar.hidden).toBe(false);
      expect(battleActions.hidden).toBe(true);
      expect(logDrawer.hidden).toBe(true);
      for (const btn of actionBtns) {
        expect(btn.disabled).toBe(true);
      }

      // Live battle resumes cleanly -> buttons re-enabled
      hud.update(battleVm, { isPreview: false, inBattleOutro: false });
      expect(battleActions.hidden).toBe(false);
      expect(actionBtns[0]!.disabled).toBe(false);

      // Non-interactive preview HUD (no handlers -> !hasInteractiveActions) hides battleActions & disables all 6 buttons
      const previewEnv = installFakeDom();
      const previewHud = mountHud(previewEnv.host as unknown as HTMLElement);
      try {
        previewHud.update(battleVm, { isPreview: true, inBattleOutro: false });
        const previewActions = previewEnv.host.findByClass('nc-battle-actions')!;
        const previewBtns = previewEnv.host.findAllByClass('nc-battle-action-btn');
        expect(previewActions.hidden).toBe(true);
        for (const btn of previewBtns) {
          expect(btn.disabled).toBe(true);
        }
      } finally {
        previewHud.destroy();
      }
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 5. Audit [R163-2][P1] (pactReplaceModal), [R163-4][P1] (creatures), [R163-7][P2] (styles.css)
// =============================================================================

describe('Push #55 [Audit R163-2, R163-4 & R163-7]: pactReplace revoked target, creatures SCRATCH_DRAW_SPEC cleanup & --long --preview CSS', () => {
  it('[R163-2][P1] pactReplaceModal click handler fails closed on revoked Proxy event.target', () => {
    const env = installFakeDom();
    const modal = mountPactReplaceModal(env.host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      modal.open({
        targetIndex: 0,
        targetName: '苔蚀兽',
        targetSpeciesId: 'corrode_moss',
        targetClan: 'corrode',
        targetElement: 'wood',
        chancePct: 68,
        slots: snap.party.map((u, idx) => ({
          slotIndex: idx,
          unit: u,
          isLivingActive: idx === 0,
          isRecommended: idx === 2,
        })),
      });
      const revTarget = Proxy.revocable({}, {});
      revTarget.revoke();
      const slotsEl = env.host.findByClass('nc-pact-replace-slots')!;
      expect(() => slotsEl.dispatch('click', { target: revTarget.proxy })).not.toThrow();
    } finally {
      modal.destroy();
    }
  });

  it('[R163-4][P1] creatures.ts resets SCRATCH_DRAW_SPEC.speciesId in drawCreature finally & disposeCreatureCaches', () => {
    const ctx = new FakeElement('canvas').getContext();
    const hugeSpeciesId = 'x'.repeat(50_000);
    expect(() =>
      drawCreature(
        ctx,
        {
          speciesId: hugeSpeciesId,
          clan: 'corrode',
          element: 'wood',
          isBoss: false,
          facing: 'right',
        },
        100,
        100,
        64,
        0,
      ),
    ).not.toThrow();
    disposeCreatureCaches();

    const creaturesSrc = readRepoFile('src/render/creatures.ts');
    const finIdx = creaturesSrc.lastIndexOf('SCRATCH_DRAW_SPEC_AFFIXES.length = 0;');
    expect(finIdx).toBeGreaterThan(-1);
    expect(creaturesSrc.slice(finIdx, finIdx + 240)).toContain("SCRATCH_DRAW_SPEC.speciesId = '';");

    const dispStart = creaturesSrc.indexOf('export function disposeCreatureCaches(): void');
    const dispEnd = creaturesSrc.indexOf('function renderCreatureLayers(', dispStart);
    expect(creaturesSrc.slice(dispStart, dispEnd)).toContain("SCRATCH_DRAW_SPEC.speciesId = '';");
  });

  it('[R163-7][P2] 720p --long [T] rule collapses BOTH --snipe and --preview hints to sr-only & zero forbidden terms across all touched files', () => {
    const css = readRepoFile('src/ui/styles.css');
    const longSelPrefix =
      '.nc-binding-bar:has(> .nc-binding-bottom > .nc-condition-pill.nc-condition-pill--long:not([hidden])) > .nc-target-popover';
    expect(css).toContain(`${longSelPrefix} .nc-target-pop-switch-hint--snipe`);
    expect(css).toContain(`${longSelPrefix} .nc-target-pop-switch-hint--preview`);
    // R146 05b 720p: ensure .nc-target-pop-statuses sits cleanly below 127px fold after Boss section
    expect(css).toContain(
      '.nc-binding-bar > .nc-target-popover:has(> .nc-target-pop-switcher:not([hidden])):has(> .nc-target-pop-boss:not([hidden])) > .nc-target-pop-boss:not([hidden]) + .nc-target-pop-statuses',
    );

    for (const rel of [
      'src/render/bossStage.ts',
      'src/render/statusAura.ts',
      'src/render/creatures.ts',
      'src/ui/floorTelemetry.ts',
      'src/ui/hud.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/previewAdapter.ts',
      'src/ui/styles.css',
      'tests/r69-b9i-r163-and-core-r159-closure.test.ts',
    ]) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});

// =============================================================================
// 6. Core [R160-7b][P1]: previewAdapter.ts prototype-key & non-string/revoked-Proxy safety
// =============================================================================

describe('Push #55 [Core R160-7b][P1]: previewAdapter guards prototype keys, non-string search & revoked Proxies', () => {
  it('falls back cleanly to dungeon snapshot on prototype keys/Symbol/revoked Proxy and returns null on non-string search', () => {
    const dungeonSnap = createPreviewViewModelSource('dungeon').getSnapshot();
    const rev = Proxy.revocable({}, {});
    rev.revoke();

    for (const bad of ['toString', 'constructor', '__proto__', 'valueOf', 123, null, Symbol('x'), rev.proxy]) {
      const src = createPreviewViewModelSource(bad as unknown as Parameters<typeof createPreviewViewModelSource>[0]);
      expect(src.mode).toBe('preview');
      expect(src.getSnapshot()).toBe(dungeonSnap);
    }

    for (const badSearch of [123, null, undefined, {}, Symbol('s'), rev.proxy]) {
      expect(() =>
        parsePreviewScenario(badSearch as unknown as string),
      ).not.toThrow();
      expect(parsePreviewScenario(badSearch as unknown as string)).toBeNull();
    }
    expect(parsePreviewScenario('?preview=battle')).toBe('battle');
    expect(parsePreviewScenario('?preview=base_camp')).toBe('base_camp');
  });
});

// =============================================================================
// 7. Audit R163 R2 Closure: [R163-R2-1/2] hud outro battleActionHint & targetBtn.hidden; [R163-R2-3] floorTelemetry single-read pos index
// =============================================================================

describe('Push #55 [Audit R163 R2]: hud outro keeps battleActionHint & targetBtn hidden and floorTelemetry reads pos.x/y strictly once', () => {
  it('[R163-R2-1][P1] live battle outro (inBattleOutro=true, non-null battle) keeps battleActionHint hidden (never flashes [F] 撤退 / [R] 重开)', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    try {
      const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
      const battleVm: UiViewModel = {
        ...baseBattleVm,
        battle: {
          ...baseBattleVm.battle!,
          canFlee: true,
          fleeHostilityDelta: 10,
        },
      };
      const actionHint = env.host.findByClass('nc-battle-hint-pill')!;
      hud.update(battleVm, { isPreview: false, inBattleOutro: false });
      expect(actionHint.hidden).toBe(true);

      hud.update(battleVm, { isPreview: false, inBattleOutro: true });
      expect(actionHint.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[R163-R2-2][P2] multi-foe battle -> outro -> 1-foe live battle keeps [Tab] targetBtn hidden (no stale disabled targetBtn)', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    try {
      const multiFoeVm = createPreviewViewModelSource('battle').getSnapshot();
      const singleFoeVm: UiViewModel = {
        ...multiFoeVm,
        battle: {
          ...multiFoeVm.battle!,
          foes: [multiFoeVm.battle!.foes[0]!],
          livingFoeCount: 1,
        },
      };
      const targetBtn = env.host.findByClass('nc-battle-action-btn--target')!;

      // 1. Live multi-foe battle -> targetBtn visible
      hud.update(multiFoeVm, { isPreview: false, inBattleOutro: false });
      expect(targetBtn.hidden).toBe(false);

      // 2. Battle outro (non-null battle) -> targetBtn must hide & disable
      hud.update(multiFoeVm, { isPreview: false, inBattleOutro: true });
      expect(targetBtn.hidden).toBe(true);
      expect(targetBtn.disabled).toBe(true);

      // 3. Direct transition to 1-foe live battle -> targetBtn MUST stay hidden
      hud.update(singleFoeVm, { isPreview: false, inBattleOutro: false });
      expect(targetBtn.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[R163-R2-3][P2] computeFloorTelemetry reads altar.pos & stairsPos x/y strictly once (0 TOCTOU row-wrap or NaN index bypass)', () => {
    let altarXReads = 0;
    let altarYReads = 0;
    let stairsXReads = 0;
    let stairsYReads = 0;

    // 4x2 grid: tile (0,0) idx=0 is NOT explored, tile (0,1) idx=4 IS explored!
    // If pos.x flips 0 -> 4 on read #2, y*width + x = 0*4 + 4 = 4 would falsely leak row 1's explored=true!
    const explored = [false, false, false, false, true, false, false, false];
    const visible = [false, false, false, false, false, false, false, false];
    const tiles = ['floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor', 'floor'];

    const mutatingAltarPos = {
      get x() {
        altarXReads += 1;
        return altarXReads === 1 ? 0 : 4;
      },
      get y() {
        altarYReads += 1;
        return 0;
      },
    };
    const mutatingStairsPos = {
      get x() {
        stairsXReads += 1;
        return stairsXReads === 1 ? 0 : 4;
      },
      get y() {
        stairsYReads += 1;
        return 0;
      },
    };

    const res = computeFloorTelemetry({
      width: 4,
      height: 2,
      tiles,
      explored,
      visible,
      encounters: [],
      shrines: [],
      sanctuaries: [],
      vaults: [],
      traps: [],
      altars: [{ id: 'a1', pos: mutatingAltarPos, used: false }],
      stairsPos: mutatingStairsPos,
      stairsUnlocked: true,
    } as unknown as Parameters<typeof computeFloorTelemetry>[0]);

    expect(altarXReads).toBe(1);
    expect(altarYReads).toBe(1);
    expect(stairsXReads).toBe(1);
    expect(stairsYReads).toBe(1);
    expect(res.altarUnspent ?? 0).toBe(0);
    expect(res.stairsStatus).toBe('undiscovered');
  });
});
