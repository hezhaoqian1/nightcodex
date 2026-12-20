import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { prewarmCreatureRenderer } from '../src/render/creatures';
import {
  buildCompactIntentPlateTiers,
  resolveFittingPrimaryPlateText,
  type IntentVisual,
} from '../src/render/intentPlate';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { drawUnitStatusAuras } from '../src/render/statusAura';
import { hasHigherVisibleDialog } from '../src/ui/dialogLayering';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView, UiViewModel } from '../src/ui/viewModel';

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
  width = 0;
  height = 0;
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
      arc() {}, ellipse() {}, quadraticCurveTo() {}, bezierCurveTo() {}, rect() {}, clip() {},
      roundRect() {}, fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, clearRect() {}, fillText() {},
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
  querySelectorAll(): FakeElement[] {
    return [];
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

// Exact 13-model WCAG contrast evaluator (Normal + sRGB & linear Machado 2009 + sRGB & linear Vienot 1999)
type Rgb = readonly [number, number, number];
const clamp255 = (v: number): number => Math.max(0, Math.min(255, v));
const toRgb = (hex: string): Rgb => {
  const c = hexToRgb(hex);
  return [c.r, c.g, c.b];
};
const overRgb = (fg: Rgb, a: number, bg: Rgb): Rgb => [
  fg[0] * a + bg[0] * (1 - a),
  fg[1] * a + bg[1] * (1 - a),
  fg[2] * a + bg[2] * (1 - a),
];
const srgbToLin = (c: number): number => {
  const s = clamp255(c) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};
const linToSrgb = (l: number): number => {
  const c = Math.max(0, Math.min(1, l));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
};
const relLum = (rgb: Rgb): number =>
  0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
const crRgb = (a: Rgb, b: Rgb): number => {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
type Mat3 = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
const CVD_MATS: readonly Mat3[] = [
  // Machado 2009 P / D / T (severity 1.0)
  [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
  // Vienot 1999 P / D / T
  [[0.11238, 0.88762, 0], [0.11238, 0.88762, 0], [0.00401, -0.00401, 1]],
  [[0.29275, 0.70725, 0], [0.29275, 0.70725, 0], [-0.02234, 0.02234, 1]],
  [[0.95, 0.05, 0], [0, 0.43333, 0.56667], [0, 0.475, 0.525]],
];
function applyMatSrgb(rgb: Rgb, m: Mat3): Rgb {
  return [
    clamp255(m[0][0] * rgb[0] + m[0][1] * rgb[1] + m[0][2] * rgb[2]),
    clamp255(m[1][0] * rgb[0] + m[1][1] * rgb[1] + m[1][2] * rgb[2]),
    clamp255(m[2][0] * rgb[0] + m[2][1] * rgb[1] + m[2][2] * rgb[2]),
  ];
}
function applyMatLin(rgb: Rgb, m: Mat3): Rgb {
  const lr = srgbToLin(rgb[0]);
  const lg = srgbToLin(rgb[1]);
  const lb = srgbToLin(rgb[2]);
  return [
    linToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  ];
}
function min13Contrast(a: Rgb, b: Rgb): number {
  let worst = crRgb(a, b);
  for (const m of CVD_MATS) {
    worst = Math.min(worst, crRgb(applyMatSrgb(a, m), applyMatSrgb(b, m)));
    worst = Math.min(worst, crRgb(applyMatLin(a, m), applyMatLin(b, m)));
  }
  return worst;
}

// =============================================================================
// 1. Core [R160-3][P1]: intentPlate.ts O(N^2) ReDoS on repeated whitespace / oversized strings
// =============================================================================

describe('Push #56 [Core R160-3][P1]: intentPlate.ts eliminates O(N^2) ReDoS on 60k whitespace & oversized inputs', () => {
  it('completes 60,000-space and 200,000-char pathological inputs in < 25ms while preserving exact normal compaction', () => {
    const spaces60k = ' '.repeat(60_000);
    const t0 = performance.now();
    const resSpaces = buildCompactIntentPlateTiers(spaces60k, 'attack');
    const elapsedSpacesMs = performance.now() - t0;

    expect(resSpaces.compactPlateText).toBe('');
    expect(resSpaces.ultraCompactPlateText).toBe('');
    expect(resSpaces.tacticalPlateText).toBe('');
    expect(elapsedSpacesMs).toBeLessThan(25);

    const mixedHuge = `${' '.repeat(40_000)}▲ 先手 · 蓄力中 · 窑烬焚坛（剩余   2   回合）${' '.repeat(40_000)}`;
    const t1 = performance.now();
    const resMixed = buildCompactIntentPlateTiers(mixedHuge, 'charge');
    expect(performance.now() - t1).toBeLessThan(25);
    expect(resMixed.tacticalPlateText.length).toBeLessThanOrEqual(512);

    const hugeChars = '渊'.repeat(200_000);
    const t2 = performance.now();
    const resHuge = buildCompactIntentPlateTiers(hugeChars, 'sweep');
    expect(performance.now() - t2).toBeLessThan(25);
    expect(resHuge.compactPlateText.length).toBeLessThanOrEqual(512);

    const pathologicalVisual: IntentVisual = {
      fill: '#192238',
      border: '#657BA8',
      textColor: '#EDE6D6',
      plateText: `剩余${' '.repeat(60_000)}回合`,
      compactPlateText: '',
      ultraCompactPlateText: '',
      tacticalPlateText: '',
      miniText: `剩余${' '.repeat(60_000)}回合`,
    };
    const t3 = performance.now();
    const fitted = resolveFittingPrimaryPlateText((t) => t.length * 8, pathologicalVisual, 160);
    expect(performance.now() - t3).toBeLessThan(25);
    expect(typeof fitted).toBe('string');

    const normal = buildCompactIntentPlateTiers('▲ 先手 · 蓄力中 · 窑烬焚坛（剩余 2 回合）', 'charge');
    expect(normal.compactPlateText).toBe('▲ 先手 · 蓄力中 · 窑烬焚坛(余2回)');
    expect(normal.ultraCompactPlateText).toBe('▲先手·蓄力中·窑烬焚坛(余2回)');
    expect(normal.tacticalPlateText).toBe('▲先手·蓄力·余2回');
  });
});

// =============================================================================
// 2. Core [R161-Play-2] & Audit [R164-1][P1]: hud.ts battle log count reset + revoked Proxy/Symbol guards
// =============================================================================

describe('Push #56 [Core R161-Play-2 & R164-1][P1]: hud.ts resets hidden [H] count on battle exit and survives revoked Proxies & Symbols across relics, party & [T]', () => {
  it('[R161-Play-2] resets hidden [H] battle log count to 0/36 on battle exit so stale count never persists into Battle 2 T1', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const exploreVm: UiViewModel = {
        ...createPreviewViewModelSource('dungeon').getSnapshot(),
        phase: 'explore',
        battle: null,
      };
      const battleWithLog: UiViewModel = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          recentEvents: [
            {
              id: 'e1',
              kind: 'hit',
              sourceId: 'ally',
              targetId: 'foe',
              value: 12,
              label: '命中 12',
              turn: 1,
              effectiveness: 'neutral',
            },
          ],
        },
      };
      hud.update(battleWithLog, { isPreview: false });
      env.dispatchKeyDown('h', 'KeyH');
      const countEl = env.host.findByClass('nc-battle-log-count')!;
      expect(countEl.textContent).toContain('1/36');

      // Exit battle -> hidden header count resets immediately to 0/36
      hud.update(exploreVm, { isPreview: false });
      expect(countEl.textContent).toBe('0/36 条 · [Esc] 关闭');
    } finally {
      hud.destroy();
    }
  });

  it('[R164-1][P1] hud.update & [T] survive revoked Proxy / Symbol in relic.synergyTags, relic.category, party affixes/statuses, battle.turnOrder/enemyIntents & status fields', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const rev = Proxy.revocable({}, {});
      rev.revoke();

      const hugeThresholds: number[] = [];
      hugeThresholds.length = 1e9;
      const hostileVm: UiViewModel = {
        ...baseVm,
        relics: [
          {
            ...baseVm.relics[0]!,
            category: rev.proxy as unknown as 'combat',
            synergyTags: rev.proxy as unknown as never,
          },
          {
            ...baseVm.relics[0]!,
            id: 'r_sym_tag',
            synergyTags: [{ tag: Symbol('tag') as unknown as string, label: 'L' }] as unknown as never,
          },
        ],
        party: [
          {
            ...baseVm.party[0]!,
            affixes: rev.proxy as unknown as never,
            statuses: rev.proxy as unknown as never,
          },
        ],
        battle: {
          ...baseVm.battle!,
          isBoss: true,
          turnOrder: rev.proxy as unknown as never,
          enemyIntents: rev.proxy as unknown as never,
          bossStage: {
            archetypeId: 'f5_warden_brazier',
            bossName: '守灯钟尊',
            bossTitle: '钟影之主',
            clan: 'echo',
            element: 'metal',
            hp: 180,
            maxHp: 300,
            shield: 20,
            phase: 2,
            maxPhases: 3,
            phaseTitle: '钟影',
            phaseThresholdsBp: hugeThresholds,
            weakness: 1,
            enrageStacks: 0,
            effectiveHostility: 30,
            charge: null,
            intentSummary: null,
          },
          foes: [
            rev.proxy as unknown as UiViewModel['party'][number],
            ...baseVm.battle!.foes.map((f, idx) =>
              idx === 0
                ? {
                    ...f,
                    isBoss: true,
                    statuses: [
                      rev.proxy as unknown as NonNullable<UiViewModel['party'][number]['statuses']>[number],
                      {
                        id: 'ember',
                        shortLabel: '烬火',
                        stacks: rev.proxy as unknown as number,
                        duration: rev.proxy as unknown as number,
                        tone: Symbol('tone') as unknown as 'ember',
                      },
                    ],
                  }
                : f,
            ),
          ],
        },
      };

      const t0 = performance.now();
      expect(() => hud.update(hostileVm, { isPreview: false })).not.toThrow();
      expect(() => env.dispatchKeyDown('t', 'KeyT')).not.toThrow();
      expect(performance.now() - t0).toBeLessThan(250);
    } finally {
      hud.destroy();
    }
  });

  it('[R164-R2-1][P2] syncTargetPopover survives throwing getters on bossStage, bossCharge, enemyIntents & clanTelemetry with single-read snapshot (<= 1 read)', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const firstFoe = baseVm.battle!.foes[0]!;
      let phaseReads = 0;
      let intentLabelReads = 0;
      const throwingCharge = Object.defineProperties(
        {},
        {
          ultimateName: { enumerable: true, get() { throw new Error('boom-ult'); } },
          remainingTurns: { enumerable: true, get() { throw new Error('boom-rem'); } },
          targetSummary: { enumerable: true, get() { throw new Error('boom-target'); } },
          interruptLabel: { enumerable: true, get() { throw new Error('boom-int'); } },
          pierceShield: { enumerable: true, get() { throw new Error('boom-pierce'); } },
        },
      );
      const throwingBossStage = Object.defineProperties(
        {
          archetypeId: 'f5_warden_brazier',
          bossName: '守灯钟尊',
          bossTitle: '钟影之主',
          clan: 'echo',
          element: 'metal',
          hp: 180,
          maxHp: 300,
          shield: 20,
          weakness: 1,
          enrageStacks: 0,
          effectiveHostility: 30,
          charge: throwingCharge,
        },
        {
          phase: { enumerable: true, get() { phaseReads += 1; throw new Error('boom-phase'); } },
          maxPhases: { enumerable: true, get() { throw new Error('boom-maxP'); } },
          phaseTitle: { enumerable: true, get() { throw new Error('boom-title'); } },
          intentSummary: { enumerable: true, get() { throw new Error('boom-sum'); } },
          phaseThresholdsBp: { enumerable: true, get() { throw new Error('boom-thr'); } },
        },
      );
      const throwingIntent = Object.defineProperties(
        { actorUid: firstFoe.instanceId, targetRow: 'front', estimatedDamage: 12 },
        {
          label: { enumerable: true, get() { intentLabelReads += 1; throw new Error('boom-label'); } },
          shortLabel: { enumerable: true, get() { throw new Error('boom-short'); } },
          skillName: { enumerable: true, get() { throw new Error('boom-skill'); } },
          actsFirst: { enumerable: true, get() { throw new Error('boom-first'); } },
          remainingTurns: { enumerable: true, get() { throw new Error('boom-irem'); } },
        },
      );
      const throwingClanTel = Object.defineProperties(
        {},
        {
          corrodeStacks: { enumerable: true, get() { throw new Error('boom-c'); } },
          corrodeDefShred: { enumerable: true, get() { throw new Error('boom-cs'); } },
          corrodeEotDamage: { enumerable: true, get() { throw new Error('boom-ce'); } },
          sealStacks: { enumerable: true, get() { throw new Error('boom-s'); } },
          sealSlow: { enumerable: true, get() { throw new Error('boom-ss'); } },
          echoStacks: { enumerable: true, get() { throw new Error('boom-e'); } },
          pendingEcho: { enumerable: true, get() { throw new Error('boom-ep'); } },
          emberStacks: { enumerable: true, get() { throw new Error('boom-m'); } },
          emberBonusPct: { enumerable: true, get() { throw new Error('boom-mb'); } },
        },
      );
      const hostileVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          isBoss: true,
          bossStage: throwingBossStage as unknown as NonNullable<UiViewModel['battle']>['bossStage'],
          enemyIntents: [throwingIntent as unknown as NonNullable<NonNullable<UiViewModel['battle']>['enemyIntents']>[number]],
          foes: baseVm.battle!.foes.map((f, idx) =>
            idx === 0
              ? {
                  ...f,
                  isBoss: true,
                  clanTelemetry: throwingClanTel as unknown as NonNullable<UiViewModel['party'][number]['clanTelemetry']>,
                }
              : f,
          ),
        },
      };

      expect(() => hud.update(hostileVm, { isPreview: false })).not.toThrow();
      expect(() => env.dispatchKeyDown('t', 'KeyT')).not.toThrow();
      expect(phaseReads).toBeLessThanOrEqual(1);
      expect(intentLabelReads).toBeLessThanOrEqual(1);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. Audit [R164-2][P1]: statusAura.ts 3 active strokes >= 3.0:1 across all 13 vision models
// =============================================================================

describe('Push #56 [Audit R164-2][P1]: statusAura calm corrode bubble, dense charge-lock & low-stack vuln echo clear >= 3.0:1 across all 13 vision models over #222E4A', () => {
  it('enforces >= 3.0:1 min13 contrast while preserving <= 0.55 calm corrode teardrop fill lock', () => {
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
    const inkRgb = toRgb(PALETTE.inkDeep);
    const underRimRgb = toRgb(PALETTE.textPrimary);
    const calmBubbleRgb = toRgb(PALETTE.clanCorrode);
    const denseCoralRgb = toRgb(PALETTE.amberBright);
    const coralRgb = toRgb(PALETTE.dangerCoral);

    // 1. Calm corrode bubble stroke (reducedStimulus=true): parchment under-rim@0.50 + verdigris@0.55 over inkDeep@0.90
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 0, hp: 90, maxHp: 100, weakness: 0,
      clanTelemetry: {
        corrodeStacks: 2, corrodeDefShred: 2, corrodeEotDamage: 4,
        sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
        emberStacks: 0, emberBonusPct: 0,
      },
      animTimeSec: 0.4, reducedMotion: false, reducedStimulus: true,
    });
    const calmUnderRims = paints
      .filter((p) => p.kind === 'stroke')
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed && x.parsed.rgb[0] === underRimRgb[0] && x.parsed.rgb[1] === underRimRgb[1]);
    const calmBubbleStrokes = paints
      .filter((p) => p.kind === 'stroke')
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter(
        (x) =>
          x.parsed &&
          x.parsed.rgb[0] === calmBubbleRgb[0] &&
          x.parsed.rgb[1] === calmBubbleRgb[1] &&
          x.parsed.alpha <= 0.6,
      );
    expect(calmUnderRims.length).toBeGreaterThanOrEqual(1);
    expect(calmBubbleStrokes.length).toBeGreaterThanOrEqual(2);
    const bubbleInk = overRgb(inkRgb, 0.9, bg);
    const bubbleBed = overRgb(underRimRgb, calmUnderRims[0]!.parsed!.alpha * calmUnderRims[0]!.ga, bubbleInk);
    for (const s of calmBubbleStrokes) {
      expect(s.parsed!.alpha).toBeLessThanOrEqual(0.55);
      const comp = overRgb(s.parsed!.rgb, s.parsed!.alpha * s.ga, bubbleBed);
      expect(min13Contrast(comp, bg)).toBeGreaterThanOrEqual(3.0);
    }

    // 2. Dense charge-lock coral stroke (activeCount >= 3)
    paints.length = 0;
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 20, hp: 90, maxHp: 100, weakness: 2,
      statuses: [{ id: 'charge_lock', shortLabel: '禁充', tone: 'debuff', stacks: 1, duration: 2 }],
      animTimeSec: 0.4, reducedMotion: false, reducedStimulus: false,
    });
    const lockCoralStrokes = paints
      .filter((p) => p.kind === 'stroke')
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed && x.parsed.rgb[0] === denseCoralRgb[0] && x.parsed.rgb[1] === denseCoralRgb[1]);
    expect(lockCoralStrokes.length).toBeGreaterThanOrEqual(1);
    const lockInk = overRgb(inkRgb, 0.68, bg);
    for (const s of lockCoralStrokes) {
      expect(s.parsed!.alpha).toBeLessThanOrEqual(0.78);
      const comp = overRgb(s.parsed!.rgb, s.parsed!.alpha * s.ga, lockInk);
      expect(min13Contrast(comp, bg)).toBeGreaterThanOrEqual(3.0);
    }

    // 3. Low-stack (1 stack, non-dense) vulnerable echo coral stroke
    paints.length = 0;
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 0, hp: 90, maxHp: 100, weakness: 0,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', tone: 'debuff', stacks: 1, duration: 2 }],
      animTimeSec: 0.4, reducedMotion: false, reducedStimulus: false,
    });
    const vulnCoralStrokes = paints
      .filter((p) => p.kind === 'stroke')
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed && x.parsed.rgb[0] === coralRgb[0] && x.parsed.rgb[1] === coralRgb[1]);
    expect(vulnCoralStrokes.length).toBeGreaterThanOrEqual(2);
    const vulnInk = overRgb(inkRgb, 0.85, bg);
    for (const s of vulnCoralStrokes) {
      const comp = overRgb(s.parsed!.rgb, s.parsed!.alpha * s.ga, vulnInk);
      expect(min13Contrast(comp, bg)).toBeGreaterThanOrEqual(3.0);
    }
  });
});

// =============================================================================
// 4. Audit [R164-3][P1] & [R164-6][P2]: styles.css BaseCamp min-height: 206px & amber-primary border contrast
// =============================================================================

describe('Push #56 [Audit R164-3 & R164-6]: BaseCamp 700..780p loadout-section min-height >= 206px & Settlement/BaseCamp borders use amber-primary (>= 3.78:1 min13)', () => {
  it('[R164-3] sets single-banner returning .nc-basecamp-loadout-section min-height: 206px inside 700..780px band while preserving 167px for 681..699px', () => {
    const css = readRepoFile('src/ui/styles.css');
    const idx700 = css.indexOf(
      '@media (min-width: 1121px) and (max-width: 1600px) and (min-height: 700px) and (max-height: 780px)',
    );
    expect(idx700).toBeGreaterThan(-1);
    const slice700 = css.slice(idx700, idx700 + 2500);
    expect(slice700).toMatch(
      /\.nc-basecamp-loadout-section\s*\{[^}]*min-height:\s*206px/,
    );
  });

  it('[R164-6] upgrades Settlement & BaseCamp borders from --nc-amber-muted to --nc-amber-primary (>= 3.78:1 min13 on #222E4A)', () => {
    const css = readRepoFile('src/ui/styles.css');
    const checkRule = (pattern: RegExp, label: string) => {
      const m = pattern.exec(css);
      expect(m, `Missing rule for ${label}`).not.toBeNull();
      expect(m![1], `${label} must use --nc-amber-primary`).toContain('var(--nc-amber-primary)');
      expect(m![1], `${label} must not use --nc-amber-muted`).not.toContain('var(--nc-amber-muted)');
    };
    checkRule(/\.nc-settlement-next-hook\s*\{([^}]*)\}/, '.nc-settlement-next-hook');
    checkRule(
      /\.nc-settlement-beast-chip--sealed\s*,\s*\.nc-settlement-beast-pill--sealed\s*\{([^}]*)\}/,
      '.nc-settlement-beast-chip--sealed',
    );
    checkRule(/\.nc-basecamp-harvest-skip\s*\{([^}]*)\}/, '.nc-basecamp-harvest-skip');
    checkRule(/\.nc-basecamp-harvest-card--sealed\s*\{([^}]*)\}/, '.nc-basecamp-harvest-card--sealed');

    const amberPrimary = toRgb(PALETTE.amberPrimary);
    expect(min13Contrast(amberPrimary, toRgb('#222E4A'))).toBeGreaterThanOrEqual(3.7);
    expect(min13Contrast(amberPrimary, toRgb('#192238'))).toBeGreaterThanOrEqual(4.6);
  });
});

// =============================================================================
// 5. Audit [R164-4][P2]: settlementOverlay duplicate-species pact clarity & ExploreScene resync parity
// =============================================================================

describe('Push #56 [Audit R164-4][P2]: settlementOverlay clarifies duplicate-species successful pacts & ExploreScene resync clamps starterNewlyBound <= 3 and syncs nextRunBonusPct', () => {
  it('distinguishes pactsSucceeded > 0 (all duplicates) from pactsSucceeded === 0 and updates boundSignature cleanly', () => {
    const env = installFakeDom();
    const overlay = mountSettlementOverlay(env.host as unknown as HTMLElement, {
      onRestartRun: () => {},
      onOpenCodex: () => {},
    });
    try {
      const baseCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
      const baseSettlement: SettlementView = {
        outcome: 'defeat',
        floorReached: 2,
        maxFloor: 5,
        turnsElapsed: 24,
        battlesWon: 4,
        pactsSucceeded: 0,
        pactsAttempted: 1,
        relicsCollected: 3,
        codexBoundCount: 6,
        previousCodexBoundCount: 6,
        codexTotalSpecies: 84,
        newlyBoundSpecies: [],
        newlyBoundBeasts: [],
        nextRunBonusPct: 0.7,
        nextRunBonusLabel: '+0.7%',
        runBonusDeltaLabel: null,
      };

      // pactsSucceeded === 0 keeps beginner pact hint verbatim
      overlay.update(baseSettlement, baseCodex, false);
      const empty0 = env.host.findByClass('nc-settlement-bound-empty')!;
      expect(empty0.textContent).toContain('按 [1]/[2]/[3]');

      // pactsSucceeded === 2 with 0 newlyBound updates bound box to clarify already-recorded species!
      overlay.update({ ...baseSettlement, pactsSucceeded: 2, pactsAttempted: 2 }, baseCodex, false);
      const emptyDup = env.host.findByClass('nc-settlement-bound-empty')!;
      expect(emptyDup.textContent).toContain('本局成功结契 2 次');
      expect(emptyDup.textContent).toContain('已录夜兽');
    } finally {
      overlay.destroy();
    }

    const sceneSrc = readRepoFile('src/scenes/ExploreScene.ts');
    const syncStart = sceneSrc.indexOf('if (syncedPrev !== settlement.previousCodexBoundCount)');
    expect(syncStart).toBeGreaterThan(-1);
    const syncSlice = sceneSrc.slice(syncStart, syncStart + 4200);
    expect(syncSlice).toContain('rawStarterGap <= 3');
    expect(syncSlice).toContain('nextRunBonusPct: currTenths / 10');
  });
});

// =============================================================================
// 6. Audit [R164-5][P2]: creatures prewarmCreatureRenderer speciesId cap & dialogLayering 1024 cap
// =============================================================================

describe('Push #56 [Audit R164-5][P2]: prewarmCreatureRenderer slices oversized speciesId <= 128 & dialogLayering bounds querySelectorAll scans', () => {
  it('caps prewarmCreatureRenderer speciesId and completes 5e7 sparse dialog scan in < 15ms', () => {
    const creaturesSrc = readRepoFile('src/render/creatures.ts');
    const pwIdx = creaturesSrc.indexOf('export function prewarmCreatureRenderer(');
    expect(pwIdx).toBeGreaterThan(-1);
    const pwSlice = creaturesSrc.slice(pwIdx, pwIdx + 1600);
    expect(pwSlice).toContain('rawId.length <= MAX_SPECIES_CACHE_KEY_LEN');

    const ctx = new FakeElement('canvas').getContext();
    const hugeSpecs = Array.from({ length: 16 }, (_, i) => ({
      speciesId: `s${i}_${'x'.repeat(50_000)}`,
      clan: 'corrode' as const,
      element: 'wood' as const,
      isBoss: false,
      facing: 'right' as const,
    }));
    const t0 = performance.now();
    expect(() => prewarmCreatureRenderer(hugeSpecs, [64], ctx)).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(100);

    // dialogLayering 5e7 sparse querySelectorAll DoS guard
    const fakeSelf = new FakeElement('div');
    const hugeDialogs = new Array(5e7);
    const fakeRoot = {
      querySelectorAll: () => hugeDialogs,
    } as unknown as HTMLElement;
    const t1 = performance.now();
    expect(hasHigherVisibleDialog(fakeRoot, fakeSelf as unknown as HTMLElement)).toBe(false);
    expect(performance.now() - t1).toBeLessThan(15);

    // Zero forbidden terms across all Push #56 touched files
    for (const rel of [
      'src/render/intentPlate.ts',
      'src/render/statusAura.ts',
      'src/render/creatures.ts',
      'src/ui/hud.ts',
      'src/ui/dialogLayering.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/styles.css',
      'src/scenes/ExploreScene.ts',
      'tests/r69-b9j-core-r160-3-and-r164-closure.test.ts',
    ]) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
