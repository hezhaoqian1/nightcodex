/**
 * R69-B8F — Audit R124 Full Closure (4 P1 + 2 P2) + 16781 R124 Top-2/Top-3/Top-4 Polish
 *
 * Covers:
 * 1. [R124 P1-1] + [R124 P1-4] Canvas Primary Foe Intent Strip (`src/render/intentPlate.ts`, `src/scenes/ExploreScene.ts`):
 *    - Adds `IntentVisual.tacticalPlateText` (skill-name-free pure tactical tier preserving glyph, `先手`,
 *      shield/heal/damage values, `(后60%)`/`后60%`, all status tags, and `本回合释放 -> ·本回释`).
 *    - Upgrades `resolveFittingPrimaryPlateText` to 6 tiers:
 *      `plateText -> compactPlateText -> ultraCompactPlateText -> guarded miniText (<= maxWidth & release-safe) -> tacticalPlateText -> mathematical ellipsis truncation (<= maxWidth)`.
 *    - Pre-trims `miniText` inside `resolveIntentVisual()`, adds WeakMap-backed `resolveCachedPrimaryPlateText()`,
 *      and removes the per-frame arrow closure in `ExploreScene.drawEnemyStatusPlate` for 0-closure / 0-measureText / 0-trim 60fps steady state.
 * 2. [R124 P1-2] 720p/640p `[T]` Enemy Inspector Hints & Single-Row Tabs (`src/ui/styles.css`):
 *    - Preserves `r69-b8c` sr-only `.nc-target-pop-switch-hint` for redundant locked/default states while restoring
 *      critical `--preview` and `--snipe` hints and enforcing single-row `.nc-target-pop-tabs` for 4-enemy packs.
 * 3. [R124 P1-3] `1024x640` & `1280x720` Enraged Shielded `.nc-binding-target-meta` Anti-Squish (`src/ui/styles.css`):
 *    - Tightens `<=1120px/<=680px` `.nc-binding-chance` (`var(--nc-fs-xs)`), `.nc-binding-chance-value` (`var(--nc-fs-md)`),
 *      and top tool buttons (`padding: 1px 4px`) plus 720p `.nc-binding-codex-pill` & `.nc-enrage-pill` padding without altering
 *      locked `后60%·越排满` HUD text (`tests/battle-skill-preview.test.ts:1041`).
 * 4. [R124 P2-1] `1024x640` Two-Row Battle Party Slot Height <= 106px (`src/ui/styles.css`):
 *    - Keeps `padding-bottom: 4px` scoped to 720p while tightening `<=1120px/<=680px` `.nc-hud--battle .nc-slot-status-row`
 *      (`padding-bottom: 2px; line-height: 1.15; max-height: 35px`) and `<=660px` `.nc-party-slot` top padding to `15px`.
 * 5. [R124 P2-2] Codex Card `contain-intrinsic-size` & Scroll Geometry Cache Invalidation (`src/ui/styles.css`, `src/ui/codexModal.ts`):
 *    - Aligns `.nc-codex-card` to `contain-intrinsic-size: auto 154px auto 176px`.
 *    - Invalidates `cachedCardGeometry` when `gridPane` scrolls (and detaches listener cleanly on `destroy()`).
 * 6. 16781 R124 Top-2 / Top-3 / Top-4:
 *    - Top-4 Canvas: `+5px` extra upward clearance in `computeRoamerScoutPillRect` when `hasStatusPill` is true (`追击 · 距N`).
 *    - Top-3 CSS: 720p `.nc-binding-factors > .nc-factor-chip` & `.nc-battle-actions` breathing room.
 *    - Top-2 CSS: 720p `.nc-hud--battle .nc-slot-status-row` tighter badge padding/tracking (`>= 12px` font) to prevent orphan `+1` wraps.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_FIXED_ANCHORS, VIEWPORT } from '../src/render/coords';
import * as intentPlateModule from '../src/render/intentPlate';
import {
  buildCompactIntentPlateTiers,
  resolveFittingPrimaryPlateText,
  type IntentVisual,
} from '../src/render/intentPlate';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  computeEncounterStatusPillY,
  computeRoamerScoutPillRect,
} from '../src/scenes/sceneHelpers';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexEntryView, CodexView, EnemyIntentView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Helpers: Workspace File & CSS Parsing
// =============================================================================

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(
  css: string,
  headerRe: RegExp,
): Array<{ readonly index: number; readonly body: string }> {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index);
    if (openBrace < 0) continue;
    let depth = 0;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: match.index, body: css.slice(openBrace + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

function measureMonoWidth(text: string, fontScale = 1): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    width += (code > 0x2e7f ? 12 : 7.2) * fontScale;
  }
  return width;
}

// =============================================================================
// Minimal Fake DOM & Recording Canvas Harness
// =============================================================================

type Listener = (ev?: Record<string, unknown>) => void;

class FakeEl {
  public readonly tagName: string;
  public className = '';
  private _textContent = '';
  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this._textContent = v ?? '';
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }
  public value = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public scrollTop = 0;
  public scrollLeft = 0;
  public scrollHeight = 400;
  public clientHeight = 400;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Set<Listener>>();
  public rectProvider: (() => DOMRect) | null = null;
  public rectReads = 0;
  public readonly classList = {
    add: (...cls: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const c of cls) s.add(c);
      this.className = Array.from(s).join(' ');
    },
    remove: (...cls: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const c of cls) s.delete(c);
      this.className = Array.from(s).join(' ');
    },
    toggle: (cls: string, force?: boolean) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      const next = force ?? !s.has(cls);
      if (next) s.add(cls);
      else s.delete(cls);
      this.className = Array.from(s).join(' ');
      return next;
    },
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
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
  dispatchEvent(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn({ target: this, currentTarget: this, preventDefault: () => {}, stopPropagation: () => {}, ...ev });
    }
  }
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
  querySelector(): null {
    return null;
  }
  querySelectorAll(sel: string): FakeEl[] {
    if (sel === 'canvas') {
      const out: FakeEl[] = [];
      const walk = (n: FakeEl): void => {
        if (n.tagName === 'CANVAS') out.push(n);
        for (const ch of n.children) walk(ch);
      };
      walk(this);
      return out;
    }
    return [];
  }
  contains(node: FakeEl | null): boolean {
    if (node === null) return false;
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  getBoundingClientRect(): DOMRect {
    this.rectReads += 1;
    if (this.rectProvider) return this.rectProvider();
    return { x: 0, y: 0, left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720, toJSON: () => ({}) };
  }
  scrollIntoView(): void {}
  focus(): void {
    const doc = (globalThis as { document?: { activeElement?: FakeEl | null } }).document;
    if (doc) doc.activeElement = this;
  }
  blur(): void {
    const doc = (globalThis as { document?: { activeElement?: FakeEl | null } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }
  getContext(): null {
    return null;
  }
}

interface InstalledEnv {
  readonly host: FakeEl;
  readonly winListeners: Map<string, Set<Listener>>;
  dispatchKeyDown(key: string): void;
  restore(): void;
}

function installFakeDom(): InstalledEnv {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevStorage = g.localStorage;
  const body = new FakeEl('body');
  const host = new FakeEl('div');
  body.appendChild(host);
  const winListeners = new Map<string, Set<Listener>>();
  const doc = {
    body,
    documentElement: new FakeEl('html'),
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    document: doc,
    location: { search: '', href: 'http://localhost/' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: Listener) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      winListeners.get(type)?.delete(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    history: { replaceState: () => {} },
  };
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
  g.window = win;
  g.document = doc;
  g.localStorage = storage;
  return {
    host,
    winListeners,
    dispatchKeyDown: (key: string) => {
      const listeners = winListeners.get('keydown');
      if (!listeners) return;
      for (const fn of Array.from(listeners)) {
        fn({
          key,
          target: doc.activeElement ?? body,
          preventDefault: () => {},
          stopPropagation: () => {},
          stopImmediatePropagation: () => {},
        });
      }
    },
    restore: () => {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevStorage === undefined) delete g.localStorage;
      else g.localStorage = prevStorage;
    },
  };
}

interface RecordingCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: Array<{ readonly text: string; readonly x: number; readonly y: number; readonly maxWidth: number | undefined }>;
  readonly rects: Array<{ readonly op: 'fillRect' | 'strokeRect'; readonly x: number; readonly y: number; readonly w: number; readonly h: number }>;
  measureCalls: number;
}

function createRecordingCanvas(fontScale = 1): RecordingCanvas {
  const texts: RecordingCanvas['texts'] = [];
  const rects: RecordingCanvas['rects'] = [];
  let font = '10px sans-serif';
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  const stack: Array<{ font: string; fillStyle: string; strokeStyle: string }> = [];

  const rec: RecordingCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    rects,
    measureCalls: 0,
  };
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw = {
    get font() { return font; },
    set font(v: string) { font = v; },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    get fillStyle() { return fillStyle; },
    set fillStyle(v: string) { fillStyle = v; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v: string) { strokeStyle = v; },
    save: () => { stack.push({ font, fillStyle, strokeStyle }); },
    restore: () => {
      const top = stack.pop();
      if (top) {
        font = top.font;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
      }
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ op: 'fillRect', x, y, w, h });
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ op: 'strokeRect', x, y, w, h });
    },
    measureText: (text: string) => {
      rec.measureCalls += 1;
      return { width: measureMonoWidth(text, fontScale) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push({ text, x, y, maxWidth });
    },
  };
  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R124 P1-1] + [R124 P1-4] Canvas Primary Foe Intent Strip & Hot-Path Cache
// =============================================================================

describe('R69-B8F #1 [R124 P1-1 + P1-4]: zero-squish tacticalPlateText, Boss release guard & 0-closure WeakMap cache', () => {
  it('fits echo_chorus, seal_charm_array, echo_shell_hymn, seal_shatter_mark, seal_rime_ward (先手) and Boss dual-status release turns <= 236px with 0% squish while preserving r69-b8d Test #2c', () => {
    activeEnv = installFakeDom();
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    const baseFoe: UnitView = vm.battle!.foes[0]!;
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      resolveIntentVisual(intent: EnemyIntentView, isEnraged: boolean): IntentVisual & { readonly tacticalPlateText?: string };
      drawEnemyStatusPlate(
        ctx: CanvasRenderingContext2D,
        foe: UnitView,
        intent: EnemyIntentView | null,
        enrageStacks: number,
        effectiveHostility: number,
        isSelectedTarget: boolean,
        baseFloorHostility?: number,
      ): void;
    };
    scene.create();

    try {
      const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
      const barW = plate.width - 24;
      const maxWidth = barW - 8; // 236px

      const hardCases: ReadonlyArray<{
        readonly name: string;
        readonly intent: EnemyIntentView;
        readonly requiredTokens: readonly string[];
      }> = [
        {
          name: 'echo_chorus (先手)',
          intent: {
            actorUid: 'foe_echo_chorus',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '千簧共振',
            label: '先手 · 叠盾回复 · 千簧共振（全体 盾+18/回+6，+2鸣/+2易伤，本回合无直伤）',
            shortLabel: '■ 全体盾+18/回6 · 千簧共振 +2鸣/+2易伤 · 先手',
            actsFirst: true,
          },
          requiredTokens: ['■', '先手', '18', '6', '+2鸣', '+2易伤'],
        },
        {
          name: 'seal_charm_array (先手)',
          intent: {
            actorUid: 'foe_seal_charm_array',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '百桃护阵',
            label: '先手 · 叠盾回复 · 百桃护阵（全体 盾+14/回+8，+1印/+1弱，本回合无直伤）',
            shortLabel: '■ 全体盾+14/回8 · 百桃护阵 +1印/+1弱 · 先手',
            actsFirst: true,
          },
          requiredTokens: ['■', '先手', '14', '8', '+1印', '+1弱'],
        },
        {
          name: 'echo_shell_hymn (先手)',
          intent: {
            actorUid: 'foe_echo_shell_hymn',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'heal',
            skillName: '螺潮润韵',
            label: '先手 · 回复叠盾 · 螺潮润韵（全体 回+4/盾+3，+1鸣/+1弱，本回合无直伤）',
            shortLabel: '+ 全体回4/盾+3 · 螺潮润韵 +1鸣/+1弱 · 先手',
            actsFirst: true,
          },
          requiredTokens: ['+', '先手', '4', '3', '+1鸣', '+1弱'],
        },
        {
          name: 'seal_shatter_mark (先手)',
          intent: {
            actorUid: 'foe_seal_shatter_mark',
            targetRow: 'front',
            estimatedDamage: 0,
            kind: 'debuff',
            skillName: '破壁铭印',
            label: '先手 · 削弱 · 破壁铭印（+2印/+1封能，自身盾+4，本回合无直伤）',
            shortLabel: '◆ 削弱 · 破壁铭印 +2印/+1封能 盾+4 · 先手',
            actsFirst: true,
          },
          requiredTokens: ['◆', '先手', '+2印', '+1封能', '盾+4'],
        },
        {
          name: 'seal_rime_ward (先手)',
          intent: {
            actorUid: 'foe_seal_rime_ward',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '霜箓护阵',
            label: '先手 · 叠盾 · 霜箓护阵（全体 +24，+2印/+1弱，本回合无直伤）',
            shortLabel: '■ 全体盾+24 · 霜箓护阵 +2印/+1弱 · 先手',
            actsFirst: true,
          },
          requiredTokens: ['■', '先手', '24', '+2印', '+1弱'],
        },
        {
          name: 'Boss dual-status piercing sweep release (normal)',
          intent: {
            actorUid: 'boss_f5_release_normal',
            targetRow: 'all',
            estimatedDamage: 34,
            kind: 'sweep',
            skillName: '渊瘴劫潮',
            label: '群攻穿盾 · 预计 34 伤 (后排60%) · +3蚀/+2易伤 · 本回合释放',
            shortLabel: '▲ 穿盾群攻 34伤 +3蚀/+2易伤',
            remainingTurns: 1,
          },
          requiredTokens: ['▲', '34伤', '后60%', '+3蚀/+2易伤', '本回释'],
        },
        {
          name: 'Boss dual-status piercing sweep release (先手)',
          intent: {
            actorUid: 'boss_f5_release_first',
            targetRow: 'all',
            estimatedDamage: 34,
            kind: 'sweep',
            skillName: '渊瘴劫潮',
            label: '先手 · 群攻穿盾 · 预计 34 伤 (后排60%) · +3蚀/+2易伤 · 本回合释放',
            shortLabel: '▲ 穿盾群攻 34伤 +3蚀/+2易伤 · 先手',
            actsFirst: true,
            remainingTurns: 1,
          },
          requiredTokens: ['▲', '先手', '34伤', '后60%', '+3蚀/+2易伤', '本回释'],
        },
      ];

      for (const tc of hardCases) {
        const vis = scene.resolveIntentVisual(tc.intent, false);
        expect(typeof vis.tacticalPlateText, `${tc.name}: IntentVisual must expose tacticalPlateText`).toBe('string');
        expect(vis.tacticalPlateText!.length, `${tc.name}: tacticalPlateText must be non-empty`).toBeGreaterThan(0);

        const rec = createRecordingCanvas(1.0);
        scene.drawEnemyStatusPlate(rec.ctx, baseFoe, tc.intent, 0, 12, true, 0);
        const strip = rec.rects.find((r) => r.op === 'fillRect' && r.w === barW && r.y === plate.y + 68)!;
        const draw = rec.texts.find((t) => t.y >= strip.y && t.y <= strip.y + strip.h)!;

        const naturalW = Math.ceil(measureMonoWidth(draw.text, 1.0));
        expect(
          naturalW,
          `${tc.name}: rendered "${draw.text}" (${naturalW}px) must NOT exceed maxWidth (${maxWidth}px)`,
        ).toBeLessThanOrEqual(maxWidth);

        for (const tok of tc.requiredTokens) {
          expect(draw.text, `${tc.name}: "${draw.text}" missing tactical token "${tok}"`).toContain(tok);
        }

        // Steady-state frame makes 0 additional measureText calls
        const m1 = rec.measureCalls;
        scene.drawEnemyStatusPlate(rec.ctx, baseFoe, tc.intent, 0, 12, true, 0);
        expect(rec.measureCalls, `${tc.name}: steady-state frame must make 0 extra measureText calls`).toBe(m1);
      }

      // Preserve r69-b8d Test #2c exact fallback ('■ 全盾+18 · 九重壁')
      const oversizedIntent: EnemyIntentView = {
        actorUid: 'oversized_ultra_fallback_b8f',
        targetRow: 'all',
        estimatedDamage: 0,
        kind: 'shield',
        skillName: '镇渊九重铁壁阵',
        label: '先手 · 叠盾 · 镇渊九重铁壁阵（全体 +18，+2弱，+2蚀，本回合无直伤）',
        shortLabel: '■ 全盾+18 · 九重壁',
      };
      const recMini = createRecordingCanvas(1.12);
      scene.drawEnemyStatusPlate(recMini.ctx, baseFoe, oversizedIntent, 0, 10, true, 0);
      const stripMini = recMini.rects.find((r) => r.op === 'fillRect' && r.w === barW && r.y === plate.y + 68)!;
      const drawMini = recMini.texts.find((t) => t.y >= stripMini.y && t.y <= stripMini.y + stripMini.h)!;
      expect(drawMini.text).toBe('■ 全盾+18 · 九重壁');

      // Step 6 mathematical guarantee: extreme narrow maxWidth still truncates cleanly with '…' <= maxWidth
      const extremeVis = scene.resolveIntentVisual(hardCases[0]!.intent, false);
      const narrowMaxW = 96;
      const fittedNarrow = resolveFittingPrimaryPlateText(
        (t) => Math.ceil(measureMonoWidth(t, 1.0)),
        extremeVis,
        narrowMaxW,
      );
      expect(fittedNarrow.endsWith('…'), `Extreme narrow fallback "${fittedNarrow}" must terminate with ellipsis`).toBe(true);
      expect(Math.ceil(measureMonoWidth(fittedNarrow, 1.0))).toBeLessThanOrEqual(narrowMaxW);

      // P1-4: pre-trimmed miniText on resolveIntentVisual
      const paddedShortIntent: EnemyIntentView = {
        actorUid: 'padded_short_label',
        targetRow: 'front',
        estimatedDamage: 12,
        kind: 'attack',
        label: '前锋 · 预计 12 伤',
        shortLabel: '  ▶ 前锋 12伤  ',
      };
      const paddedVis = scene.resolveIntentVisual(paddedShortIntent, false);
      expect(paddedVis.miniText).toBe('▶ 前锋 12伤');

      // P1-4: WeakMap-cached resolveCachedPrimaryPlateText makes 0 measureFn calls in steady state
      const cachedFn = (
        intentPlateModule as unknown as {
          resolveCachedPrimaryPlateText?: <THost>(
            visual: IntentVisual,
            ctx: CanvasRenderingContext2D,
            maxWidth: number,
            host: THost,
            measureWidth: (host: THost, ctx: CanvasRenderingContext2D, text: string) => number,
          ) => string;
        }
      ).resolveCachedPrimaryPlateText;
      expect(typeof cachedFn, 'src/render/intentPlate.ts must export resolveCachedPrimaryPlateText').toBe('function');

      const recA = createRecordingCanvas(1.0);
      const recB = createRecordingCanvas(1.0);
      let measureInvocations = 0;
      const measureHost = { scale: 1.0 };
      const staticMeasure = (
        host: { scale: number },
        _ctx: CanvasRenderingContext2D,
        text: string,
      ): number => {
        measureInvocations += 1;
        return Math.ceil(measureMonoWidth(text, host.scale));
      };
      const firstHit = cachedFn!(extremeVis, recA.ctx, 236, measureHost, staticMeasure);
      const callsAfterFirst = measureInvocations;
      expect(callsAfterFirst).toBeGreaterThan(0);
      const secondHit = cachedFn!(extremeVis, recA.ctx, 236, measureHost, staticMeasure);
      expect(secondHit).toBe(firstHit);
      expect(measureInvocations, 'Steady-state cache hit must invoke measureWidth 0 times').toBe(callsAfterFirst);

      // Context or maxWidth change recomputes cleanly
      const narrowerHit = cachedFn!(extremeVis, recA.ctx, 96, measureHost, staticMeasure);
      expect(Math.ceil(measureMonoWidth(narrowerHit, 1.0))).toBeLessThanOrEqual(96);
      expect(measureInvocations).toBeGreaterThan(callsAfterFirst);
      const callsAfterNarrow = measureInvocations;
      cachedFn!(extremeVis, recB.ctx, 236, measureHost, staticMeasure);
      expect(measureInvocations).toBeGreaterThan(callsAfterNarrow);
    } finally {
      scene.dispose();
    }

    // P1-4 source hygiene: drawEnemyStatusPlate must use resolveCachedPrimaryPlateText without per-frame arrow closure
    const exploreSrc = readWorkspaceFile('src/scenes/ExploreScene.ts');
    const plateFnStart = exploreSrc.indexOf('private drawEnemyStatusPlate(');
    const plateFnEnd = exploreSrc.indexOf('Victory / Defeat Settlement Overlay', plateFnStart);
    const plateFnBody = exploreSrc.slice(plateFnStart, plateFnEnd);
    expect(plateFnBody).toContain('resolveCachedPrimaryPlateText(');
    expect(plateFnBody).not.toMatch(/\(text\)\s*=>\s*this\.measureMono12CeilWidth/);

    // Direct buildCompactIntentPlateTiers contract check
    const tiers = buildCompactIntentPlateTiers(
      '▲ 先手 · 群攻穿盾 · 预计 34 伤 (后排60%) · +3蚀/+2易伤 · 本回合释放',
      'sweep',
    ) as { compactPlateText: string; ultraCompactPlateText: string; tacticalPlateText?: string };
    expect(tiers.tacticalPlateText).toBeDefined();
    expect(tiers.tacticalPlateText).toContain('本回释');
    expect(Math.ceil(measureMonoWidth(tiers.tacticalPlateText!, 1.0))).toBeLessThanOrEqual(236);
  });
});

// =============================================================================
// 2, 3, 4 & Top-2/Top-3: Audit R124 CSS Layout & Readability Fixes
// =============================================================================

describe('R69-B8F #2/#3/#4 + Top-2/Top-3 [R124 P1-2, P1-3, P2-1]: styles.css layout, hints & slot height closure', () => {
  it('[R124 P1-2] keeps default switch-hint collapsed at <=780px while restoring --preview/--snipe hints & enforcing single-row .nc-target-pop-tabs', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');

    // Preserve r69-b8c:726 default sr-only collapse
    const collapseMatch = /\.nc-target-pop-switch-hint\s*\{[^}]*width:\s*1px[^}]*\}/.exec(body780);
    expect(collapseMatch, 'Default .nc-target-pop-switch-hint must remain visually collapsed at <=780px').not.toBeNull();

    // Critical --preview / --snipe restoration must appear AFTER the collapse rule
    const restoreRe =
      /\.nc-target-pop-switch-hint--preview\s*,\s*\.nc-target-pop-switch-hint--snipe\s*\{([^}]*)\}/;
    const restoreMatch = restoreRe.exec(body780);
    expect(restoreMatch, 'Must restore .nc-target-pop-switch-hint--preview, .nc-target-pop-switch-hint--snipe at <=780px').not.toBeNull();
    expect(restoreMatch!.index).toBeGreaterThan(collapseMatch!.index);
    const restoreBody = restoreMatch![1]!;
    expect(restoreBody).toMatch(/position:\s*static/);
    expect(restoreBody).toMatch(/width:\s*auto/);
    expect(restoreBody).toMatch(/height:\s*auto/);
    expect(restoreBody).toMatch(/clip:\s*auto/);
    expect(restoreBody).toMatch(/text-overflow:\s*ellipsis/);

    // Truly single-row 4-enemy tabs
    expect(body780).toMatch(
      /\.nc-target-pop-tabs\s*\{[^}]*flex-wrap:\s*nowrap[^}]*overflow-x:\s*auto[^}]*gap:\s*2px/s,
    );
    expect(body780).toMatch(
      /\.nc-target-pop-tab\s*\{[^}]*flex:\s*0\s+1\s+auto[^}]*min-width:\s*0/s,
    );
  });

  it('[R124 P1-3] recovers horizontal space in <=1120px/<=680px & <=780px .nc-binding-top so enraged back-row shielded target-meta never squishes', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const h1120 = extractMediaBlocks(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    const last1120Body = h1120[h1120.length - 1]!.body;

    // 720p codex + enrage pill compaction & expanded target-meta width
    expect(body780).toMatch(/\.nc-binding-codex-pill\s*\{[^}]*padding:\s*0\s+4px/);
    expect(body780).toMatch(/\.nc-binding-target\s+\.nc-enrage-pill\s*\{[^}]*padding:\s*1px\s+4px/);
    expect(body780).toMatch(/\.nc-binding-target-meta\s*\{[^}]*max-width:\s*212px/);
    expect(body780).toMatch(/\.nc-binding-chance\s*\{[^}]*font-size:\s*var\(--nc-fs-xs\)/s);
    expect(body780).toMatch(/\.nc-binding-chance-value\s*\{[^}]*font-size:\s*var\(--nc-fs-md\)/);

    // 1024x640 compact chance typography + sr-only prefix with AAA '契' marker + 196px meta cap (preserving r69-b8c & r62 contracts)
    expect(last1120Body).toMatch(
      /\.nc-binding-chance\s*\{[^}]*padding:\s*1px\s+5px[^}]*font-size:\s*var\(--nc-fs-xs\)/s,
    );
    expect(last1120Body).toMatch(
      /\.nc-binding-chance-value\s*\{[^}]*font-size:\s*var\(--nc-fs-md\)/,
    );
    expect(last1120Body).toMatch(
      /\.nc-binding-chance-label::before\s*\{[^}]*content:\s*'契'[^}]*color:\s*inherit/s,
    );
    expect(last1120Body).toMatch(
      /\.nc-binding-chance-prefix\s*\{[^}]*width:\s*1px[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/s,
    );
    expect(last1120Body).toMatch(/\.nc-binding-target-meta\s*\{[^}]*max-width:\s*196px/);
    expect(last1120Body).toMatch(
      /\.nc-binding-top\s+\.nc-target-inspect-btn[\s\S]*?\.nc-binding-top\s+\.nc-battle-log-btn\s*\{[^}]*padding:\s*1px\s+4px/,
    );
    expect(last1120Body).toMatch(
      /\.nc-binding-top\s*>\s*\.nc-btn\.nc-target-inspect-btn[\s\S]*?padding:\s*1px\s+3px/,
    );
    expect(last1120Body).toMatch(/\.nc-binding-top\s*\{[^}]*gap:\s*[45]px/);
    expect(last1120Body).toMatch(/\.nc-binding-bar\s*>\s*\.nc-binding-top\s*\{[^}]*gap:\s*3px/);
    expect(last1120Body).toMatch(/\.nc-binding-target\s+\.nc-meta-pill\s*\{[^}]*padding:\s*1px\s+4px/);

    // Runtime hud.ts check: bindingChanceLabel preserves exact textContent WITH and WITHOUT attemptsRemaining
    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update({
        ...battleSnap,
        battle: {
          ...battleSnap.battle!,
          binding: {
            ...battleSnap.battle!.binding!,
            attemptsRemaining: undefined,
            maxAttempts: undefined,
          },
        },
      });
      const labelEl = activeEnv.host.findByClass('nc-binding-chance-label')!;
      const prefixEl = activeEnv.host.findByClass('nc-binding-chance-prefix')!;
      const remEl = activeEnv.host.findByClass('nc-binding-chance-rem')!;
      expect(labelEl).not.toBeNull();
      expect(prefixEl.textContent).toBe('结契成功率');
      expect(remEl.hidden).toBe(true);
      expect(labelEl.textContent).toBe('结契成功率');

      hud.update({
        ...battleSnap,
        battle: {
          ...battleSnap.battle!,
          binding: {
            ...battleSnap.battle!.binding!,
            attemptsRemaining: 2,
            maxAttempts: 3,
          },
        },
      });
      expect(prefixEl.textContent).toBe('结契率');
      expect(remEl.hidden).toBe(false);
      expect(remEl.textContent).toBe('（余 2/3）');
      expect(labelEl.textContent).toBe('结契率（余 2/3）');
    } finally {
      hud.destroy();
    }

    // R2 non-blocking nit: non-numeric shield/heal with status rider retains verb in tacticalPlateText
    const nonNumericShield = buildCompactIntentPlateTiers('■ 叠盾 · 虚壁（自身，+1弱，本回合无直伤）', 'shield');
    expect(nonNumericShield.tacticalPlateText).toContain('叠盾');
  });

  it('[R124 P2-1 + Top-2 + Top-3] caps 1024x640 2-row party slot <= 106px, keeps 720p 4px status bottom padding, tightens 720p battle badges & relaxes 720p factor chips', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const h1120 = extractMediaBlocks(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    const last1120Body = h1120[h1120.length - 1]!.body;
    const h660 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    const last660Body = h660[h660.length - 1]!.body;

    // 720p retains padding-bottom: 4px + tighter Top-2 battle status badges
    expect(body780).toMatch(/\.nc-hud--battle\s+\.nc-slot-status-row\s*\{[^}]*padding-bottom:\s*4px/);
    expect(body780).toMatch(
      /\.nc-hud--battle\s+\.nc-slot-status-row\s+\.nc-status-badge[\s\S]*?padding:\s*0\s+2px/,
    );

    // 720p Top-3 factor chip breathing room
    expect(body780).toMatch(/\.nc-binding-factors\s*>\s*\.nc-factor-chip\s*\{[^}]*gap:\s*5px/);

    // 1024x640 removes padding-bottom: 4px inflation and enforces compact 35px cap
    const battleStatus1120 = /\.nc-hud--battle\s+\.nc-slot-status-row\s*\{([^}]*)\}/.exec(last1120Body)?.[1] ?? '';
    expect(battleStatus1120).not.toMatch(/padding-bottom:\s*4px/);
    expect(battleStatus1120).toMatch(/padding-bottom:\s*2px/);
    expect(battleStatus1120).toMatch(/line-height:\s*1\.15/);
    expect(battleStatus1120).toMatch(/max-height:\s*35px/);

    // Trailing <=660px trims vertical stack to 105px <= 106px (border 2 + pad 16 + header 30 + gaps 2 + vital 20 + status 35)
    expect(last660Body).toMatch(/\.nc-party-slot-wrap\s*>\s*\.nc-party-slot:not\(\.nc-party-slot--empty\)\s*\{[^}]*padding:\s*15px\s+8px\s+1px/);
    expect(last660Body).toMatch(/\.nc-party-slot--active\s*\{[^}]*padding-top:\s*15px[^}]*padding-bottom:\s*1px/s);
    expect(last660Body).toMatch(/\.nc-slot-portrait\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/s);
    expect(last660Body).toMatch(
      /\.nc-slot-content,\s*\.nc-party-slot--active\s+\.nc-slot-content,\s*\.nc-party-slot-wrap\s*>\s*\.nc-party-slot\s+\.nc-slot-content\s*\{[^}]*gap:\s*1px/s,
    );
    expect(last660Body).toMatch(/\.nc-vital-block\s*\{[^}]*gap:\s*1px/);
    expect(last660Body).toMatch(/\.nc-bar-track\s*\{[^}]*height:\s*5px/);
    expect(last660Body).toMatch(/\.nc-slot-name,\s*\.nc-row-chip,\s*\.nc-affix-chip\s*\{[^}]*line-height:\s*1\.1/);
  });
});

// =============================================================================
// 5. [R124 P2-2] Codex Card contain-intrinsic-size & Scroll Cache Invalidation
// =============================================================================

describe('R69-B8F #5 [R124 P2-2]: .nc-codex-card intrinsic-size alignment & gridPane scroll geometry invalidation', () => {
  it('aligns .nc-codex-card contain-intrinsic-size to auto 154px auto 176px and invalidates cachedCardGeometry when gridPane scrolls', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    expect(css).toMatch(
      /\.nc-codex-card\s*\{[^}]*content-visibility:\s*auto[^}]*contain-intrinsic-size:\s*auto\s+154px\s+auto\s+176px/s,
    );

    // Runtime scroll invalidation test in codexModal
    activeEnv = installFakeDom();
    const snap = createPreviewViewModelSource('dungeon').getSnapshot();
    const baseEntries = snap.codex.entries;
    const entries6: CodexEntryView[] = Array.from({ length: 6 }, (_, idx) => ({
      ...baseEntries[idx % baseEntries.length]!,
      speciesId: `sp_scroll_${idx}`,
      name: `测试兽${idx}`,
      discovered: true,
      boundCount: 1,
    }));
    const codexView: CodexView = {
      ...snap.codex,
      entries: entries6,
      totalSpecies: 6,
      discoveredCount: 6,
      boundSpeciesCount: 6,
    };

    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement);
    try {
      modal.open(codexView);
      const gridPane = activeEnv.host.findByClass('nc-codex-grid-pane')!;
      const cards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cards).toHaveLength(6);

      // Lay out a 2-row x 3-column grid whose viewport Y shifts on scroll
      let scrollOffsetY = 0;
      cards.forEach((card, idx) => {
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        card.rectProvider = () => ({
          x: col * 160,
          y: row * 180 - scrollOffsetY,
          left: col * 160,
          top: row * 180 - scrollOffsetY,
          right: col * 160 + 154,
          bottom: row * 180 + 176 - scrollOffsetY,
          width: 154,
          height: 176,
          toJSON: () => ({}),
        });
      });

      cards[0]!.focus();
      activeEnv.dispatchKeyDown('ArrowDown');
      expect(cards[3]!.classList.contains('nc-codex-card--selected')).toBe(true);
      const readsAfterFirstArrow = cards[0]!.rectReads;
      expect(readsAfterFirstArrow).toBeGreaterThan(0);

      // Without scroll, repeated ArrowUp uses cached geometry (0 new getBoundingClientRect reads)
      activeEnv.dispatchKeyDown('ArrowUp');
      expect(cards[0]!.classList.contains('nc-codex-card--selected')).toBe(true);
      expect(cards[0]!.rectReads).toBe(readsAfterFirstArrow);

      // After gridPane scrolls, geometry cache MUST be invalidated so next ArrowDown re-measures
      scrollOffsetY = 180;
      gridPane.scrollTop = 180;
      gridPane.dispatchEvent('scroll');
      activeEnv.dispatchKeyDown('ArrowDown');
      expect(cards[3]!.classList.contains('nc-codex-card--selected')).toBe(true);
      expect(
        cards[0]!.rectReads,
        'gridPane scroll must call invalidateCardGeometryCache() so subsequent keyboard nav re-measures fresh rects',
      ).toBeGreaterThan(readsAfterFirstArrow);
    } finally {
      modal.destroy();
    }

    // Verify listener cleanup on destroy() & preserved r69-b7y/b8e DETAIL_ACTIVE_CUE_HEIGHT_PX=34 contract
    const gridPaneAfterDestroy = activeEnv.host.findByClass('nc-codex-grid-pane');
    expect(gridPaneAfterDestroy).toBeNull();
    const codexSrc = readWorkspaceFile('src/ui/codexModal.ts');
    expect(codexSrc).toMatch(/gridPane\.addEventListener\(\s*'scroll'/);
    expect(codexSrc).toMatch(/gridPane\.removeEventListener\?\.\(\s*'scroll'/);
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_CUE_HEIGHT_PX\s*=\s*34\b/);
  });
});

// =============================================================================
// 6. 16781 R124 Top-4 Canvas: Extra +5px Upward Clearance Above Chasing Pill
// =============================================================================

describe('R69-B8F #6 [16781 R124 Top-4]: extra +5px upward clearance for scout pill above chasing beast status pill', () => {
  it('shifts scout pill up by +5px when hasStatusPill is true while keeping non-chasing idle roamers unchanged', () => {
    const roamerPos = { x: 8, y: 7 };
    const playerSouth = { x: 8, y: 8 };
    const tileSize = 52;
    const encCy = 308;

    const statusPillTop = computeEncounterStatusPillY(roamerPos, playerSouth, encCy, tileSize, 20);
    const scoutChasingSouth = computeRoamerScoutPillRect({
      roamerPos,
      playerPos: playerSouth,
      roamerCenterX: 640,
      roamerCenterY: encCy,
      tileSize,
      hasStatusPill: true,
      pillWidth: 240,
      pillHeight: 24,
    });
    const scoutIdleSouth = computeRoamerScoutPillRect({
      roamerPos,
      playerPos: playerSouth,
      roamerCenterX: 640,
      roamerCenterY: encCy,
      tileSize,
      hasStatusPill: false,
      pillWidth: 240,
      pillHeight: 24,
    });

    // Chasing pill flipped above beast: scout pill now leaves >= 11px clearance above statusPillTop (was 6px -> +5px)
    expect(statusPillTop - (scoutChasingSouth.y + scoutChasingSouth.height)).toBeGreaterThanOrEqual(11);
    // Idle roamer (no status pill) stays at exact baseline Y = 308 - 26 - 24 - 6 = 252
    expect(scoutIdleSouth.y).toBe(252);

    // Chasing roamer when player is NOT directly south also gains +5px upward clearance vs idle
    const playerEast = { x: 10, y: 7 };
    const scoutChasingEast = computeRoamerScoutPillRect({
      roamerPos,
      playerPos: playerEast,
      roamerCenterX: 640,
      roamerCenterY: encCy,
      tileSize,
      hasStatusPill: true,
      pillWidth: 240,
      pillHeight: 24,
    });
    const scoutIdleEast = computeRoamerScoutPillRect({
      roamerPos,
      playerPos: playerEast,
      roamerCenterX: 640,
      roamerCenterY: encCy,
      tileSize,
      hasStatusPill: false,
      pillWidth: 240,
      pillHeight: 24,
    });
    expect(scoutIdleEast.y - scoutChasingEast.y).toBe(5);
  });
});

// =============================================================================
// 7. Strict Redlines Across All R69-B8F Owned Files
// =============================================================================

describe('R69-B8F Redlines: zero forbidden patterns, >= 12px fonts, balanced CSS braces & strict @media cascade', () => {
  it('enforces all TypeScript, CSS, and originality redlines across every modified file', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    // 1. Zero active blur, zero pure hex, zero 100vh, >= 12px font floor
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(css).not.toMatch(/\b100vh\b/i);
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 2. Balanced braces & strict 780px < 660px cascade invariant
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // 3. Owned TS/CSS files redline audit
    const ownedFiles = [
      'src/render/intentPlate.ts',
      'src/scenes/ExploreScene.ts',
      'src/scenes/sceneHelpers.ts',
      'src/ui/codexModal.ts',
      'src/ui/hud.ts',
      'src/ui/styles.css',
    ] as const;
    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripCssComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Forbidden ★ glyph in ${rel}`).not.toContain('★');
      if (rel.endsWith('.ts')) {
        expect(src, `@ts-ignore/@ts-expect-error/eslint-disable in ${rel}`).not.toMatch(
          /@ts-ignore|@ts-expect-error|eslint-disable/,
        );
        expect(src, `innerHTML in ${rel}`).not.toMatch(/\.innerHTML\b/);
        expect(src, `Math.random in ${rel}`).not.toMatch(/\bMath\.random\b/);
      }
    }
  });
});
