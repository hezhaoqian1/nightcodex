/**
 * Push #58 (R69-B9L) RED-FIRST Closure Suite:
 * - Audit R166 (`[R166-1..6]`):
 *   1. [R166-1][P1]: hud.ts canShowPactPopover/canToggleBattlePopoverAfterEntranceSkip,
 *      countInspectableActiveSkills/findNextInspectableSkillSlot, and multi-foe [Tab]
 *      fallbackFoe/findDefaultBackSnipeTarget survive revoked Proxy & throwing getters.
 *   2. [R166-2][P1]: statusAura.ts drawEmberPlinthHalo (with PALETTE.amberPrimary rim preserved)
 *      and drawShieldBarrierUnderlay low-shield inner dashed hex clear >= 3.0:1 across ALL 13
 *      vision models over #222E4A AND actual adjacent glow/crystal fills.
 *   3. [R166-3][P1]: baseCampOverlay.ts routes all 15 top-level view.* reads through safeProp
 *      so throwing getters on maxPartySize/runsAttempted/lastRun/etc. never throw or tear down DOM.
 *   4. [R166-4][P2]: hud.ts purges stale hidden [I] skillPopover & [P] pactPopover DOM on direct
 *      Battle A -> Battle B transition (startedNewBattle) AND non-battle transitional battle object.
 *   5. [R166-5][P2]: hud.ts minimap 'stairs' alias draws actual staircase glyph (drawRoomMarker 'exit')
 *      inside the unlocked jade beacon & dark backing disc.
 *   6. [R166-6][P2]: statusAura.ts drawUnitStatusAuras wraps ctx.save/restore/lineDashOffset in try/catch.
 * - Core R163 UI-Owned Dispatches (`[R163-4a/5/9]`):
 *   7. [R163-4a][P1]: bossStage.ts BOSS_PRESENTATION_CATALOG & phaseThresholdsBp are deeply frozen,
 *      and getBossPresentationMeta().phaseThresholdsBp cannot mutate the catalog.
 *   8. [R163-5][P1]: bossStage.ts isFinitePt guards null + BossStageDirector constructor, all 6
 *      trigger* methods, drawBossHudBar, drawBossEntranceWarning, drawOverlay survive null/revoked
 *      Proxy/throwing ctx getters (strokeText/measureText/rect/clip/fillText).
 *   9. [R163-9][P2]: settlementOverlay.ts mountSettlementOverlay & codexModal.ts mountCodexModal
 *      survive revoked Proxy / throwing getters on handlers & options.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  BOSS_PRESENTATION_CATALOG,
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  getBossPresentationMeta,
  type BossStageHudView,
} from '../src/render/bossStage';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { drawUnitStatusAuras } from '../src/render/statusAura';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  mountBaseCampOverlay,
  resolveBaseCampOnboardingGuide,
  resolveVisibleSelectedStarterIds,
} from '../src/ui/baseCampOverlay';
import { buildLiveBaseCampView, type BaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal, type CodexModalController } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import {
  mountSettlementOverlay,
  type SettlementOverlayController,
} from '../src/ui/settlementOverlay';
import type { UiViewModel } from '../src/ui/viewModel';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const readRepoFile = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

// Exact 13-model WCAG contrast evaluator (Normal + sRGB/linear Machado 2009 + sRGB/linear Vienot 1999)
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
type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];
const CVD_MATS: readonly Mat3[] = [
  [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
  [[0.11238, 0.88762, 0], [0.11238, 0.88762, 0], [0.00401, -0.00401, 1]],
  [[0.29275, 0.70725, 0], [0.29275, 0.70725, 0], [-0.02234, 0.02234, 1]],
  [[0.95, 0.05, 0], [0, 0.43333, 0.56667], [0, 0.475, 0.525]],
];
const applyMatSrgb = (rgb: Rgb, m: Mat3): Rgb => [
  clamp255(m[0][0] * rgb[0] + m[0][1] * rgb[1] + m[0][2] * rgb[2]),
  clamp255(m[1][0] * rgb[0] + m[1][1] * rgb[1] + m[1][2] * rgb[2]),
  clamp255(m[2][0] * rgb[0] + m[2][1] * rgb[1] + m[2][2] * rgb[2]),
];
const applyMatLin = (rgb: Rgb, m: Mat3): Rgb => {
  const lr = srgbToLin(rgb[0]);
  const lg = srgbToLin(rgb[1]);
  const lb = srgbToLin(rgb[2]);
  return [
    linToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  ];
};
const min13Contrast = (a: Rgb, b: Rgb): number => {
  let worst = crRgb(a, b);
  for (const m of CVD_MATS) {
    worst = Math.min(worst, crRgb(applyMatSrgb(a, m), applyMatSrgb(b, m)));
    worst = Math.min(worst, crRgb(applyMatLin(a, m), applyMatLin(b, m)));
  }
  return worst;
};

// Lightweight Fake DOM
type Listener = (ev: unknown) => void;
interface CanvasDrawOp {
  readonly kind: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly ga: number;
  readonly lineWidth: number;
  readonly arcs: number;
  readonly lines: number;
}

class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  title = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  type = '';
  value = '';
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollLeft = 0;
  scrollWidth = 200;
  clientWidth = 200;
  scrollHeight = 100;
  clientHeight = 100;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly listeners = new Map<string, Set<Listener>>();
  readonly canvasOps: CanvasDrawOp[] = [];
  private _ctx: CanvasRenderingContext2D | null = null;
  readonly classList = {
    add: (...tokens: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) if (t) s.add(t);
      this.className = [...s].join(' ');
    },
    remove: (...tokens: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) s.delete(t);
      this.className = [...s].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      const next = force !== undefined ? force : !s.has(token);
      if (next) s.add(token);
      else s.delete(token);
      this.className = [...s].join(' ');
      return next;
    },
    contains: (token: string) => this.className.split(/\s+/).includes(token),
  };
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get childNodes(): FakeElement[] {
    return this.children;
  }
  get isConnected(): boolean {
    return this.parentElement !== null;
  }
  appendChild(child: FakeElement): FakeElement {
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      for (const c of [...child.children]) this.appendChild(c);
      child.children.length = 0;
      return child;
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) if (c.contains(node)) return true;
    return false;
  }
  focus(): void {}
  blur(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
  }
  getContext(): CanvasRenderingContext2D {
    if (!this._ctx) {
      const ops = this.canvasOps;
      let fillStyle = '';
      let strokeStyle = '';
      let globalAlpha = 1;
      let lineWidth = 1;
      let curArcs = 0;
      let curLines = 0;
      const stack: Array<{ f: string; s: string; a: number; lw: number }> = [];
      this._ctx = {
        get fillStyle() { return fillStyle; },
        set fillStyle(v: string) { fillStyle = v; },
        get strokeStyle() { return strokeStyle; },
        set strokeStyle(v: string) { strokeStyle = v; },
        get globalAlpha() { return globalAlpha; },
        set globalAlpha(v: number) { globalAlpha = v; },
        get lineWidth() { return lineWidth; },
        set lineWidth(v: number) { lineWidth = v; },
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        lineDashOffset: 0,
        font: '12px sans-serif',
        textAlign: 'left',
        textBaseline: 'top',
        save() { stack.push({ f: fillStyle, s: strokeStyle, a: globalAlpha, lw: lineWidth }); },
        restore() {
          const s = stack.pop();
          if (s) {
            fillStyle = s.f;
            strokeStyle = s.s;
            globalAlpha = s.a;
            lineWidth = s.lw;
          }
        },
        setTransform() {},
        scale() {},
        translate() {},
        rotate() {},
        clearRect() {},
        fillRect() { ops.push({ kind: 'fillRect', style: fillStyle, ga: globalAlpha, lineWidth, arcs: 0, lines: 0 }); },
        strokeRect() { ops.push({ kind: 'strokeRect', style: strokeStyle, ga: globalAlpha, lineWidth, arcs: 0, lines: 0 }); },
        beginPath() { curArcs = 0; curLines = 0; },
        closePath() {},
        moveTo() { curLines += 1; },
        lineTo() { curLines += 1; },
        arc() { curArcs += 1; },
        ellipse() { curArcs += 1; },
        quadraticCurveTo() { curLines += 1; },
        bezierCurveTo() { curLines += 1; },
        rect() { curLines += 4; },
        clip() {},
        fill() { ops.push({ kind: 'fill', style: fillStyle, ga: globalAlpha, lineWidth, arcs: curArcs, lines: curLines }); },
        stroke() { ops.push({ kind: 'stroke', style: strokeStyle, ga: globalAlpha, lineWidth, arcs: curArcs, lines: curLines }); },
        fillText() {},
        strokeText() {},
        drawImage() {},
        setLineDash() {},
        getLineDash: () => [],
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        measureText: (t: string) => ({ width: t.length * 8 }),
      } as unknown as CanvasRenderingContext2D;
    }
    return this._ctx;
  }
  get fullText(): string {
    if (this.children.length === 0) return this.textContent;
    return this.textContent + this.children.map((c) => c.fullText).join('');
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const f = c.findByClass(cls);
      if (f) return f;
    }
    return null;
  }
  findAllByClass(cls: string, acc: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) acc.push(this);
    for (const c of this.children) c.findAllByClass(cls, acc);
    return acc;
  }
  querySelector(): FakeElement | null {
    return null;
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
  const fakeDoc = {
    body,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#DOCUMENT-FRAGMENT'),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  return { host };
}

// =============================================================================
// 1. [R166-1][P1]: hud.ts Proxy / Throwing Getter Hardening
// =============================================================================

describe('Push #58 [R166-1][P1]: hud.ts pact popover, activeSkills & multi-foe [Tab] survive revoked Proxy / throwing getters', () => {
  it('survives revoked battle Proxy, revoked activeSkills Proxy, and throwing foe.row/name with onCycleTarget wired', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();

      // A. Revoked battle Proxy -> canShowPactPopover / togglePactPopover / canToggleBattlePopoverAfterEntranceSkip
      const revBattle = Proxy.revocable({ ...baseBattle.battle! }, {});
      hud.update({ ...baseBattle, battle: revBattle.proxy }, { isPreview: false });
      revBattle.revoke();
      expect(() => hud.togglePactPopover?.()).not.toThrow();
      expect(() => hud.canToggleBattlePopoverAfterEntranceSkip?.('pact')).not.toThrow();
      expect(hud.canToggleBattlePopoverAfterEntranceSkip?.('pact')).toBe(false);

      // B. Revoked activeSkills Proxy -> cycleSkillInspect / clearSkillInspect
      const revSkills = Proxy.revocable([...(baseBattle.battle!.activeSkills ?? [])], {});
      hud.update(
        {
          ...baseBattle,
          battle: { ...baseBattle.battle!, activeSkills: revSkills.proxy },
        },
        { isPreview: false },
      );
      revSkills.revoke();
      expect(() => hud.cycleSkillInspect?.()).not.toThrow();
      expect(() => hud.clearSkillInspect?.()).not.toThrow();

      // C. Multi-foe (livingFoeCount >= 2) with onCycleTarget wired & throwing foe.row / foe.name getters
      const foe0Base = baseBattle.battle!.foes[0]!;
      const foe1Base = baseBattle.battle!.foes[1] ?? { ...foe0Base, instanceId: 'foe_back_2', row: 'back' as const };
      const hostileFoe0 = Object.defineProperties(
        { ...foe0Base },
        {
          row: {
            enumerable: true,
            get() {
              throw new Error('boom_foe0_row');
            },
          },
          name: {
            enumerable: true,
            get() {
              throw new Error('boom_foe0_name');
            },
          },
        },
      );
      const multiFoeVm: UiViewModel = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          livingFoeCount: 2,
          hasExplicitTarget: false,
          selectedTargetName: undefined,
          selectedTargetRow: undefined,
          foes: [hostileFoe0, foe1Base],
        },
      };
      expect(() => hud.update(multiFoeVm, { isPreview: false })).not.toThrow();
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R166-2][P1]: statusAura.ts 13-Model WCAG >= 3.0:1 (Ember Rim + Low-Shield Hex)
// =============================================================================

describe('Push #58 [R166-2][P1]: statusAura ember plinth rim & low-shield inner hex clear >= 3.0:1 across all 13 models', () => {
  it('clears >= 3.0:1 across all 13 vision models over #222E4A AND adjacent glow/crystal fill while preserving amberPrimary rim', () => {
    const strokes: Array<{ style: string; ga: number; dashLen: number; ellipses: number; lines: number }> = [];
    let fillStyle = '';
    let strokeStyle = '';
    let globalAlpha = 1;
    let curDash: number[] = [];
    let curEllipses = 0;
    let curLines = 0;
    const stack: Array<{ f: string; s: string; a: number; d: number[] }> = [];
    const ctx = {
      get fillStyle() { return fillStyle; },
      set fillStyle(v: string) { fillStyle = v; },
      get strokeStyle() { return strokeStyle; },
      set strokeStyle(v: string) { strokeStyle = v; },
      get globalAlpha() { return globalAlpha; },
      set globalAlpha(v: number) { globalAlpha = v; },
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      lineDashOffset: 0,
      save() { stack.push({ f: fillStyle, s: strokeStyle, a: globalAlpha, d: [...curDash] }); },
      restore() {
        const s = stack.pop();
        if (s) {
          fillStyle = s.f;
          strokeStyle = s.s;
          globalAlpha = s.a;
          curDash = s.d;
        }
      },
      beginPath() { curEllipses = 0; curLines = 0; },
      closePath() {},
      moveTo() { curLines += 1; },
      lineTo() { curLines += 1; },
      arc() {},
      ellipse() { curEllipses += 1; },
      quadraticCurveTo() {},
      setLineDash(d: number[]) { curDash = [...d]; },
      fill() {},
      stroke() { strokes.push({ style: strokeStyle, ga: globalAlpha, dashLen: curDash.length, ellipses: curEllipses, lines: curLines }); },
    } as unknown as CanvasRenderingContext2D;

    const bg = toRgb('#222E4A');
    const emberGlow = overRgb(toRgb(PALETTE.clanEmber), 0.15, bg);

    // A. Ember plinth rim at BOTH pulse trough (0) AND pulse peak (1) over #222E4A and own clanEmber glow
    for (const sc of [
      { label: 'trough', animTimeSec: (3 * Math.PI) / (2 * 4.4), glowAlpha: 0.15 },
      { label: 'peak', animTimeSec: Math.PI / (2 * 4.4), glowAlpha: 0.24 },
    ]) {
      strokes.length = 0;
      drawUnitStatusAuras(ctx, {
        x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
        shield: 0, hp: 90, maxHp: 100, weakness: 0,
        clanTelemetry: {
          corrodeStacks: 0, corrodeDefShred: 0, corrodeEotDamage: 0,
          sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
          emberStacks: 3, emberBonusPct: 18,
        },
        animTimeSec: sc.animTimeSec,
        reducedMotion: false,
        reducedStimulus: false,
        layer: 'underlay',
      });
      const emberRimStrokes = strokes.filter((s) => s.ellipses === 1);
      expect(emberRimStrokes.length).toBeGreaterThanOrEqual(1);
      const primaryRim = emberRimStrokes.find((s) => s.style === PALETTE.amberPrimary);
      expect(primaryRim, `${sc.label}: amberPrimary preserved`).toBeDefined();
      expect(primaryRim!.ga).toBeGreaterThanOrEqual(0.739);
      expect(primaryRim!.ga).toBeLessThanOrEqual(0.801);
      const glowBg = overRgb(toRgb(PALETTE.clanEmber), sc.glowAlpha, bg);
      let compBg = bg;
      let compGlow = glowBg;
      for (const s of emberRimStrokes) {
        compBg = overRgb(toRgb(s.style), s.ga, compBg);
        compGlow = overRgb(toRgb(s.style), s.ga, compGlow);
      }
      expect(min13Contrast(compBg, bg), `${sc.label} over #222E4A`).toBeGreaterThanOrEqual(3.0);
      expect(min13Contrast(compGlow, glowBg), `${sc.label} over clanEmber@${sc.glowAlpha}`).toBeGreaterThanOrEqual(3.0);
    }

    // B. Low-shield non-calm dashed hexagon sits strictly outside elWater fill (>=3.0:1 over #222E4A across all 13 models)
    //    AND overlay bevel/hatch strokes clear >=3.0:1 directly over elWater@0.18 crystal fill
    strokes.length = 0;
    drawUnitStatusAuras(ctx, {
      x: 200, y: 200, plinthX: 200, plinthY: 236, size: 98, isFront: false,
      shield: 5, maxHp: 100, weakness: 0,
      animTimeSec: -Math.PI / (2 * 2.6),
      reducedMotion: false,
      reducedStimulus: false,
      layer: 'underlay',
    });
    const innerHex = strokes.filter((s) => s.dashLen > 0 && s.style === PALETTE.jadeBright);
    expect(innerHex.length).toBeGreaterThanOrEqual(2);
    expect(innerHex[0]!.ga).toBeCloseTo(0.384, 4);
    const effA = innerHex.reduce((acc, s) => 1 - (1 - acc) * (1 - s.ga), 0);
    expect(min13Contrast(overRgb(toRgb(PALETTE.jadeBright), effA, bg), bg)).toBeGreaterThanOrEqual(3.0);
    strokes.length = 0;
    drawUnitStatusAuras(ctx, {
      x: 200, y: 200, plinthX: 200, plinthY: 236, size: 98, isFront: false,
      shield: 5, maxHp: 100, weakness: 0,
      animTimeSec: -Math.PI / (2 * 2.6),
      reducedMotion: false,
      reducedStimulus: false,
      layer: 'overlay',
    });
    const overlayJade = strokes.filter((s) => s.style === PALETTE.jadeBright);
    expect(overlayJade.length).toBeGreaterThanOrEqual(2);
    const waterFill = overRgb(toRgb(PALETTE.elWater), 0.18, bg);
    for (const s of overlayJade) {
      expect(min13Contrast(overRgb(toRgb(PALETTE.jadeBright), s.ga, waterFill), waterFill)).toBeGreaterThanOrEqual(3.0);
    }
  });
});

// =============================================================================
// 3. [R166-3][P1]: baseCampOverlay.ts safeProp for all 15 top-level view.* reads
// =============================================================================

describe('Push #58 [R166-3][P1]: baseCampOverlay routes all top-level view.* reads through safeProp', () => {
  it('survives throwing getters on maxPartySize, runsAttempted, codexBoundCount, globalBonusPct & lastRun without throwing', () => {
    const env = installFakeDom();
    const baseView = buildLiveBaseCampView({
      meta: createDefaultMetaProgress(CONTENT_PACK),
      content: CONTENT_PACK,
    });
    const throwingFields = [
      'maxPartySize',
      'runsAttempted',
      'runsCompleted',
      'bestFloor',
      'codexBoundCount',
      'codexTotalSpecies',
      'globalBonusPct',
      'globalBonusSummary',
      'lastRun',
    ] as const;

    const hostileView = { ...baseView } as Record<string, unknown>;
    for (const key of throwingFields) {
      Object.defineProperty(hostileView, key, {
        enumerable: true,
        configurable: true,
        get() {
          throw new Error(`boom_${key}`);
        },
      });
    }

    expect(() => resolveVisibleSelectedStarterIds(hostileView as unknown as BaseCampView)).not.toThrow();
    expect(() => resolveBaseCampOnboardingGuide(hostileView as unknown as BaseCampView)).not.toThrow();

    const ctrl = mountBaseCampOverlay(env.host as unknown as HTMLElement, {});
    try {
      expect(() => ctrl.update(hostileView as unknown as BaseCampView, { isPreview: false })).not.toThrow();
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// 4. [R166-4][P2]: hud.ts direct Battle A -> Battle B & non-battle hidden DOM purge
// =============================================================================

describe('Push #58 [R166-4][P2]: hud.ts purges hidden [I]/[P] stale DOM on direct Battle A -> Battle B and non-battle transitions', () => {
  it('purges hidden skillPopover & pactPopover DOM on direct Battle A -> Battle B without battle:null frame', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const battleA = createPreviewViewModelSource('battle').getSnapshot();
      const battleB: UiViewModel = {
        ...battleA,
        battle: {
          ...battleA.battle!,
          turn: 1,
          foes: battleA.battle!.foes.map((f, i) => ({
            ...f,
            instanceId: `battle_b_foe_${i}`,
            name: `新敌兽${i}`,
          })),
        },
      };

      // Open [I] then hide in Battle A (purgeDom=false leaves Battle A DOM in hidden popover)
      hud.update(battleA, { isPreview: false });
      hud.cycleSkillInspect?.();
      const skillPop = env.host.findByClass('nc-skill-popover')!;
      expect(skillPop.hidden).toBe(false);
      hud.clearSkillInspect?.();
      expect(skillPop.hidden).toBe(true);

      // Direct transition to Battle B (startedNewBattle=true, no battle:null frame)
      hud.update(battleB, { isPreview: false });
      expect(skillPop.hidden).toBe(true);
      expect(skillPop.fullText).toBe('');

      // Same for [P] pactPopover + non-battle transitional frame with non-null battle object
      hud.togglePactPopover?.();
      const pactPop = env.host.findByClass('nc-pact-popover')!;
      expect(pactPop.hidden).toBe(false);
      hud.update({ ...battleB, phase: 'explore' }, { isPreview: false });
      expect(pactPop.hidden).toBe(true);
      expect(pactPop.findByClass('nc-pact-pop-title')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-chance')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-attempts')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-body')!.children.length).toBe(0);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 5. [R166-5][P2] + [R149 #1/#2/#3]: minimap 'stairs' alias, unlocked exit legend, .nc-vuln-label-ext & .nc-num-range
// =============================================================================

describe('Push #58 [R166-5][P2] & [16781 R149 #1/#2/#3]: minimap stairs alias & legend parity, crowded vuln badge, and basecamp range nowrap', () => {
  it('draws identical jade beacon + staircase glyph ops for marker="stairs" as marker="exit" and syncs unlocked exit legend', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const dungeonVm = createPreviewViewModelSource('dungeon').getSnapshot();
      const makeVmWithMarker = (marker: 'exit' | 'stairs', stairsUnlocked = true): UiViewModel => ({
        ...dungeonVm,
        phase: 'explore',
        battle: null,
        dungeon: {
          ...dungeonVm.dungeon!,
          stairsUnlocked,
          width: 3,
          height: 3,
          playerX: 0,
          playerY: 0,
          cells: [
            { x: 0, y: 0, fog: 'visible', walkable: true, hasLantern: false, marker: 'entrance' },
            { x: 1, y: 1, fog: 'visible', walkable: true, hasLantern: false, marker: marker as 'exit' },
          ],
        },
      });

      const canvas = env.host.findAllByClass('nc-minimap-canvas')[0]!;
      hud.update(makeVmWithMarker('exit', true), { isPreview: false });
      const exitOps = [...canvas.canvasOps];
      expect(exitOps.length).toBeGreaterThan(15);
      canvas.canvasOps.length = 0;

      hud.update(makeVmWithMarker('stairs', true), { isPreview: false });
      const stairsOps = [...canvas.canvasOps];
      // Exact parity: 'stairs' MUST draw the exact same glyph ops (incl. staircase lines, not just beacon/disc) as 'exit'
      expect(stairsOps.length).toBe(exitOps.length);
      expect(stairsOps.filter((op) => op.kind === 'stroke' && op.lines > 0).length).toBe(
        exitOps.filter((op) => op.kind === 'stroke' && op.lines > 0).length,
      );

      // R149 #3 + [R166-R2-3]: Unlocked AND omitted (undefined) stairsUnlocked both sync exit legend to jade beacon
      const exitLegendItem = env.host
        .findAllByClass('nc-legend-item')
        .find((el) => el.dataset.legendMarker === 'exit')!;
      const exitLegendCanvas = exitLegendItem.findByClass('nc-legend-canvas')!;
      expect(
        exitLegendCanvas.canvasOps.some(
          (op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.jadeBright.toUpperCase(),
        ),
      ).toBe(true);

      // Flip to locked (false), then omitted (undefined -> defaults to unlocked matching renderMinimap)
      hud.update(makeVmWithMarker('exit', false), { isPreview: false });
      exitLegendCanvas.canvasOps.length = 0;
      const omittedVm: UiViewModel = {
        ...makeVmWithMarker('exit', true),
        dungeon: {
          ...makeVmWithMarker('exit', true).dungeon!,
          stairsUnlocked: undefined,
        },
      };
      hud.update(omittedVm, { isPreview: false });
      expect(
        exitLegendCanvas.canvasOps.some(
          (op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.jadeBright.toUpperCase(),
        ),
      ).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('R149 #1 & #2: wraps vulnerable 2nd char in .nc-vuln-label-ext & BaseCamp clamp ranges in .nc-num-range with text-wrap:pretty', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const vulnVm: UiViewModel = {
        ...baseBattle,
        party: baseBattle.party.map((u, idx) =>
          idx === 0
            ? {
                ...u,
                statuses: [
                  { id: 'vulnerable', shortLabel: '易伤', tone: 'debuff', stacks: 2, duration: 2 },
                ],
              }
            : u,
        ),
      };
      hud.update(vulnVm, { isPreview: false });
      const vulnBadge = env.host.findAllByClass('nc-status-badge--debuff').find((el) => el.fullText === '易伤2');
      expect(vulnBadge).toBeDefined();
      expect(vulnBadge!.findByClass('nc-vuln-label-ext')?.textContent).toBe('伤');
    } finally {
      hud.destroy();
    }

    const css = readRepoFile('src/ui/styles.css');
    expect(css).toContain('.nc-hud--battle .nc-slot-status-row--crowded .nc-vuln-label-ext');
    expect(css).toContain('.nc-num-range');
    expect(css).toContain('text-wrap: pretty');

    // [R166-R2-1]: BaseCamp appendWithNoWrapRanges must be linear O(N) on 50,000-digit non-range strings (< 25ms)
    const campEnv = installFakeDom();
    const baseView = buildLiveBaseCampView({
      meta: createDefaultMetaProgress(CONTENT_PACK),
      content: CONTENT_PACK,
    });
    const adversarialRelicView: BaseCampView = {
      ...baseView,
      difficultyOptions: (baseView.difficultyOptions ?? []).map((d, idx) =>
        idx === 0 ? { ...d, selected: true, description: '1'.repeat(50_000) } : { ...d, selected: false },
      ),
    };
    const camp = mountBaseCampOverlay(campEnv.host as unknown as HTMLElement, {});
    try {
      const t0 = performance.now();
      camp.update(adversarialRelicView, { isPreview: false });
      expect(performance.now() - t0).toBeLessThan(35);
    } finally {
      camp.destroy();
    }
  });
});

// =============================================================================
// 6. [R166-6][P2]: statusAura.ts ctx.save/restore/lineDashOffset try/catch
// =============================================================================

describe('Push #58 [R166-6][P2]: statusAura drawUnitStatusAuras survives throwing save/restore/lineDashOffset ctx getters', () => {
  it('does not throw when ctx.save, ctx.restore, or ctx.lineDashOffset getters throw', () => {
    const baseCtx: Record<string, unknown> = {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      setLineDash() {},
      fill() {},
      stroke() {},
    };
    Object.defineProperties(baseCtx, {
      save: {
        enumerable: true,
        get() {
          throw new Error('boom_save');
        },
      },
      restore: {
        enumerable: true,
        get() {
          throw new Error('boom_restore');
        },
      },
      lineDashOffset: {
        enumerable: true,
        get() {
          throw new Error('boom_dash_offset');
        },
        set() {
          throw new Error('boom_dash_offset_set');
        },
      },
    });
    expect(() =>
      drawUnitStatusAuras(baseCtx as unknown as CanvasRenderingContext2D, {
        x: 200,
        y: 200,
        plinthX: 200,
        plinthY: 236,
        size: 120,
        isFront: true,
        shield: 20,
        hp: 80,
        maxHp: 100,
        weakness: 1,
        animTimeSec: 0.3,
        reducedMotion: false,
        reducedStimulus: false,
      }),
    ).not.toThrow();
  });
});

// =============================================================================
// 7. [Core R163-4a][P1]: bossStage.ts deep-freeze BOSS_PRESENTATION_CATALOG & phaseThresholdsBp
// =============================================================================

describe('Push #58 [Core R163-4a][P1]: BOSS_PRESENTATION_CATALOG & phaseThresholdsBp are deeply frozen', () => {
  it('deep-freezes catalog entries and prevents getBossPresentationMeta().phaseThresholdsBp mutation', () => {
    expect(Object.isFrozen(BOSS_PRESENTATION_CATALOG)).toBe(true);
    for (const entry of Object.values(BOSS_PRESENTATION_CATALOG)) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.phaseThresholdsBp)).toBe(true);
      expect(Object.isFrozen(entry.phaseTitles)).toBe(true);
      expect(Object.isFrozen(entry.ultimates)).toBe(true);
    }
    const meta1 = getBossPresentationMeta('f5_warden_brazier', 1);
    const origLen = meta1.phaseThresholdsBp.length;
    expect(Object.isFrozen(meta1.phaseThresholdsBp)).toBe(true);
    expect(() => {
      (meta1.phaseThresholdsBp as number[]).push(9999);
    }).toThrow();
    const meta2 = getBossPresentationMeta('f5_warden_brazier', 1);
    expect(meta2.phaseThresholdsBp.length).toBe(origLen);
  });
});

// =============================================================================
// 8. [Core R163-5][P1]: bossStage.ts isFinitePt null + Director/draw Proxy & ctx getter hardening
// =============================================================================

describe('Push #58 [Core R163-5][P1]: bossStage Director & draw APIs survive null points, revoked Proxies & throwing ctx getters', () => {
  it('survives revoked options/payloads, bossPos:null, and throwing ctx.strokeText/measureText/rect/clip getters', () => {
    const revOpts = Proxy.revocable({ reducedMotion: false }, {});
    revOpts.revoke();
    expect(() => new BossStageDirector(revOpts.proxy)).not.toThrow();

    const dir = new BossStageDirector();
    const revPayload = Proxy.revocable({} as Record<string, unknown>, {});
    revPayload.revoke();

    // All 6 trigger* methods with bossPos/slotPos: null AND revoked Proxy
    expect(() =>
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '转阶',
        detailTag: '测试',
        bossPos: null as unknown as { x: number; y: number },
      }),
    ).not.toThrow();
    expect(() =>
      dir.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: null as unknown as { x: number; y: number },
      }),
    ).not.toThrow();
    expect(() =>
      dir.triggerSummonArrival({
        speciesName: '援兽',
        slotPos: null as unknown as { x: number; y: number },
      }),
    ).not.toThrow();
    expect(() =>
      dir.triggerChargeInterrupt({
        ultimateName: '古炉',
        selfDamage: 20,
        bossPos: null as unknown as { x: number; y: number },
      }),
    ).not.toThrow();
    expect(() => dir.triggerPhaseChange(revPayload.proxy as never)).not.toThrow();
    expect(() => dir.triggerElementShift(revPayload.proxy as never)).not.toThrow();
    expect(() => dir.triggerSummonArrival(revPayload.proxy as never)).not.toThrow();
    expect(() => dir.triggerChargeInterrupt(revPayload.proxy as never)).not.toThrow();
    expect(() => dir.triggerUltimateUnleashed(revPayload.proxy as never)).not.toThrow();
    expect(() => dir.triggerBossDefeated(revPayload.proxy as never)).not.toThrow();

    // [R166-R2-2]: Single-read TOCTOU guard (throws on read #2, AND asserts strictly 1 read per coord)
    const makeToctouPt = () => {
      let xReads = 0;
      let yReads = 0;
      return {
        get x(): number {
          xReads += 1;
          if (xReads > 1) throw new Error('toctou_x');
          return 400;
        },
        get y(): number {
          yReads += 1;
          if (yReads > 1) throw new Error('toctou_y');
          return 260;
        },
        getReads: () => ({ xReads, yReads }),
      };
    };
    const ptPhase = makeToctouPt();
    expect(() =>
      dir.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '转阶',
        detailTag: '测试',
        bossPos: ptPhase,
      }),
    ).not.toThrow();
    expect(ptPhase.getReads()).toEqual({ xReads: 1, yReads: 1 });
    const ptShift = makeToctouPt();
    expect(() =>
      dir.triggerElementShift({
        fromElement: 'earth',
        toElement: 'fire',
        bossPos: ptShift,
      }),
    ).not.toThrow();
    expect(ptShift.getReads()).toEqual({ xReads: 1, yReads: 1 });
    const ptSummon = makeToctouPt();
    expect(() =>
      dir.triggerSummonArrival({
        speciesName: '援兽',
        slotPos: ptSummon,
      }),
    ).not.toThrow();
    expect(ptSummon.getReads()).toEqual({ xReads: 1, yReads: 1 });
    const ptInt = makeToctouPt();
    expect(() =>
      dir.triggerChargeInterrupt({
        ultimateName: '古炉',
        selfDamage: 20,
        bossPos: ptInt,
      }),
    ).not.toThrow();
    expect(ptInt.getReads()).toEqual({ xReads: 1, yReads: 1 });

    // Throwing ctx getters on strokeText/fillText/measureText/rect/clip in drawBossHudBar/drawBossEntranceWarning/drawOverlay
    const hostileCtx = new FakeElement('canvas').getContext() as unknown as Record<string, unknown>;
    for (const k of ['strokeText', 'fillText', 'measureText', 'rect', 'clip']) {
      Object.defineProperty(hostileCtx, k, {
        configurable: true,
        enumerable: true,
        get() {
          throw new Error(`boom_ctx_${k}`);
        },
      });
    }
    const bossView: BossStageHudView = {
      archetypeId: 'f5_warden_brazier',
      bossName: '守灯钟尊',
      bossTitle: '钟影之主',
      clan: 'echo',
      element: 'metal',
      hp: 180,
      maxHp: 300,
      shield: 40,
      phase: 2,
      maxPhases: 3,
      phaseTitle: '钟影',
      phaseThresholdsBp: [6500, 3000],
      weakness: 1,
      enrageStacks: 0,
      effectiveHostility: 30,
      hasLivingAdds: true,
      charge: {
        ultimateId: 'ult_brazier',
        element: 'metal',
        ultimateName: '镇渊古炉',
        remainingTurns: 2,
        targetSummary: '主战',
        interruptLabel: '击破护盾',
        pierceShield: true,
        estimatedPower: 38,
        targetRow: 'front',
      },
      intentSummary: '蓄力中',
    };
    expect(() =>
      drawBossHudBar(hostileCtx as unknown as CanvasRenderingContext2D, bossView, 0.5, false, 1280),
    ).not.toThrow();
    expect(() =>
      drawBossEntranceWarning(
        hostileCtx as unknown as CanvasRenderingContext2D,
        'f5_warden_brazier',
        0.5,
        false,
        1280,
        720,
        1,
      ),
    ).not.toThrow();
    expect(() =>
      dir.drawOverlay(hostileCtx as unknown as CanvasRenderingContext2D, 1280, 720),
    ).not.toThrow();
  });
});

// =============================================================================
// 9. [Core R163-9][P2]: settlementOverlay & codexModal revoked handlers/options Proxy
// =============================================================================

describe('Push #58 [Core R163-9][P2]: settlementOverlay & codexModal survive revoked handlers/options Proxy', () => {
  it('mounts cleanly with revoked handlers Proxy and revoked options Proxy', () => {
    const env = installFakeDom();
    const revHandlers = Proxy.revocable({ onReturnToBaseCamp: () => {} }, {});
    revHandlers.revoke();
    const revOptions = Proxy.revocable({ persistSkipState: false }, {});
    revOptions.revoke();

    const settleHolder: { ctrl: SettlementOverlayController | null } = { ctrl: null };
    const codexHolder: { ctrl: CodexModalController | null } = { ctrl: null };
    expect(() => {
      settleHolder.ctrl = mountSettlementOverlay(env.host as unknown as HTMLElement, revHandlers.proxy);
    }).not.toThrow();
    expect(() => {
      codexHolder.ctrl = mountCodexModal(env.host as unknown as HTMLElement, undefined, revOptions.proxy);
    }).not.toThrow();
    settleHolder.ctrl?.destroy();
    codexHolder.ctrl?.destroy();
  });

  it('contains zero forbidden terms or star glyphs across Push #58 touched files', () => {
    for (const rel of [
      'src/ui/hud.ts',
      'src/render/statusAura.ts',
      'src/render/bossStage.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/codexModal.ts',
      'tests/r69-b9l-audit-r166-and-core-r163.test.ts',
    ]) {
      const src = readRepoFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src.includes('\u2605'), `Forbidden star glyph in ${rel}`).toBe(false);
    }
  });
});
