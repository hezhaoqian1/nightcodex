import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BattleEntranceDirector } from '../src/render/battleEntrance';
import { ELEMENT_LABELS, PALETTE, contrastRatio, hexToRgb, withAlpha } from '../src/render/palette';
import { createRun, step, type RunState, type StarterCreatureSpec } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  DungeonView,
  MinimapCellView,
  RoomMarker,
  SkillSlotView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Spy Harness
// =============================================================================

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly segments: number;
}

class MinimapCanvasSpy {
  public readonly fillRects: RecordedRect[] = [];
  public readonly strokes: RecordedStroke[] = [];
  public readonly ctx: CanvasRenderingContext2D;

  private _fillStyle = '';
  private _strokeStyle = '';
  private _lineWidth = 1;
  private _shadowBlur = 0;
  private _maxShadowBlur = 0;
  private _saveCount = 0;
  private _restoreCount = 0;
  private _currentSegments = 0;
  private _nonFiniteCount = 0;

  constructor() {
    const checkFinite = (...vals: number[]): void => {
      for (const v of vals) {
        if (!Number.isFinite(v)) {
          this._nonFiniteCount += 1;
        }
      }
    };

    const self = this;
    this.ctx = {
      get fillStyle() {
        return self._fillStyle;
      },
      set fillStyle(val: string) {
        self._fillStyle = String(val);
      },
      get strokeStyle() {
        return self._strokeStyle;
      },
      set strokeStyle(val: string) {
        self._strokeStyle = String(val);
      },
      get lineWidth() {
        return self._lineWidth;
      },
      set lineWidth(val: number) {
        self._lineWidth = val;
      },
      get shadowBlur() {
        return self._shadowBlur;
      },
      set shadowBlur(val: number) {
        self._shadowBlur = val;
        if (val > self._maxShadowBlur) self._maxShadowBlur = val;
      },
      globalAlpha: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      save() {
        self._saveCount += 1;
      },
      restore() {
        self._restoreCount += 1;
      },
      setTransform() {},
      clearRect(x: number, y: number, w: number, h: number) {
        checkFinite(x, y, w, h);
      },
      translate(x: number, y: number) {
        checkFinite(x, y);
      },
      scale(x: number, y: number) {
        checkFinite(x, y);
      },
      rotate(rad: number) {
        checkFinite(rad);
      },
      beginPath() {
        self._currentSegments = 0;
      },
      closePath() {},
      moveTo(x: number, y: number) {
        checkFinite(x, y);
      },
      lineTo(x: number, y: number) {
        checkFinite(x, y);
        self._currentSegments += 1;
      },
      quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
        checkFinite(cpx, cpy, x, y);
      },
      bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
        checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
      },
      arc(x: number, y: number, r: number, s: number, e: number) {
        checkFinite(x, y, r, s, e);
      },
      ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
        checkFinite(x, y, rx, ry, rot, s, e);
      },
      rect(x: number, y: number, w: number, h: number) {
        checkFinite(x, y, w, h);
      },
      clip() {},
      fillRect(x: number, y: number, w: number, h: number) {
        checkFinite(x, y, w, h);
        self.fillRects.push({ x, y, w, h, fillStyle: self._fillStyle });
      },
      strokeRect(x: number, y: number, w: number, h: number) {
        checkFinite(x, y, w, h);
        self.strokes.push({ strokeStyle: self._strokeStyle, lineWidth: self._lineWidth, segments: 4 });
      },
      fill() {},
      stroke() {
        self.strokes.push({
          strokeStyle: self._strokeStyle,
          lineWidth: self._lineWidth,
          segments: self._currentSegments,
        });
      },
      setLineDash() {},
      fillText() {},
      strokeText() {},
      measureText: (t: string) => ({ width: t.length * 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
  }

  public reset(): void {
    this.fillRects.length = 0;
    this.strokes.length = 0;
    this._saveCount = 0;
    this._restoreCount = 0;
    this._nonFiniteCount = 0;
    this._maxShadowBlur = 0;
  }

  public saveCount(): number {
    return this._saveCount;
  }

  public restoreCount(): number {
    return this._restoreCount;
  }

  public maxShadowBlur(): number {
    return this._maxShadowBlur;
  }

  public nonFiniteCount(): number {
    return this._nonFiniteCount;
  }
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public remove(): void {
    if (this.parentNode && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).includes(token);
  }
  public add(token: string): void {
    this.toggle(token, true);
  }
  public remove(token: string): void {
    this.toggle(token, false);
  }
  public toggle(token: string, force?: boolean): boolean {
    const tokens = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const shouldHave = force !== undefined ? force : !tokens.has(token);
    if (shouldHave) tokens.add(token);
    else tokens.delete(token);
    this.el.className = Array.from(tokens).join(' ');
    return shouldHave;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public textContentWrites = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly canvasSpy: MinimapCanvasSpy | null;
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
    this.canvasSpy = this.tagName === 'CANVAS' ? new MinimapCanvasSpy() : null;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textContentWrites += 1;
    this._textContent = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public blur(): void {}

  public getContext(type: string): CanvasRenderingContext2D | null {
    return type === '2d' && this.canvasSpy ? this.canvasSpy.ctx : null;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) {
      out.push(...c.findAll(pred));
    }
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface TestDomHarness {
  readonly host: FakeElement;
  restore(): void;
}

function installTestDom(): TestDomHarness {
  const keys = [
    'window',
    'document',
    'Node',
    'Element',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLCanvasElement',
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const fakeDoc = {
    activeElement: null,
    body: new FakeElement('body'),
    createElement: (tag: string) => (tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag)),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const setGlobal = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeButtonElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', fakeDoc);
  setGlobal('window', fakeWin);

  return {
    host: new FakeElement('div'),
    restore() {
      for (const [k, desc] of saved.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
}

let activeDom: TestDomHarness | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// CVD Contrast Math (Machado 2009 linear-sRGB + sRGB CVD matrices)
// =============================================================================

type Rgb3 = readonly [number, number, number];
type Matrix3x3 = readonly [number, number, number, number, number, number, number, number, number];

const MACHADO_PROTAN: Matrix3x3 = [
  0.152286, 1.052583, -0.204868,
  0.114503, 0.786281, 0.099216,
  -0.003882, -0.048116, 1.051998,
];
const MACHADO_DEUTAN: Matrix3x3 = [
  0.367322, 0.860646, -0.227968,
  0.280085, 0.672501, 0.047413,
  -0.011820, 0.042940, 0.968881,
];
const MACHADO_TRITAN: Matrix3x3 = [
  1.255528, -0.076749, -0.178779,
  -0.078411, 0.930809, 0.147602,
  0.004733, 0.691367, 0.303900,
];

function linChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function parseColorRgba(style: string): { readonly rgb: Rgb3; readonly alpha: number } {
  const rgbaMatch = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/.exec(style.trim());
  if (rgbaMatch) {
    return {
      rgb: [Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3])],
      alpha: Number(rgbaMatch[4]),
    };
  }
  const { r, g, b } = hexToRgb(style);
  return { rgb: [r, g, b], alpha: 1 };
}

function compositeOver(fg: Rgb3, alpha: number, bgHex: string): string {
  const bg = hexToRgb(bgHex);
  const r = Math.round(fg[0] * alpha + bg.r * (1 - alpha));
  const g = Math.round(fg[1] * alpha + bg.g * (1 - alpha));
  const b = Math.round(fg[2] * alpha + bg.b * (1 - alpha));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function simulateMachadoHex(hex: string, m: Matrix3x3): string {
  const { r, g, b } = hexToRgb(hex);
  const rl = linChannel(r);
  const gl = linChannel(g);
  const bl = linChannel(b);
  const nr = delinChannel(rl * m[0] + gl * m[1] + bl * m[2]);
  const ng = delinChannel(rl * m[3] + gl * m[4] + bl * m[5]);
  const nb = delinChannel(rl * m[6] + gl * m[7] + bl * m[8]);
  return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`;
}

// =============================================================================
// Test Dungeon & Live Battle Helpers
// =============================================================================

function buildTestDungeon(options?: {
  readonly floor?: number;
  readonly specialCell?: {
    readonly x: number;
    readonly y: number;
    readonly fog: MinimapCellView['fog'];
    readonly marker: string;
    readonly walkable?: boolean;
    readonly chasing?: boolean;
    readonly hasLantern?: boolean;
  };
}): DungeonView {
  const width = 16;
  const height = 16;
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inVisRoom = x >= 2 && x <= 5 && y >= 2 && y <= 4;
      const inExpRoom = x >= 9 && x <= 12 && y >= 8 && y <= 10;
      let fog: MinimapCellView['fog'] = 'hidden';
      let walkable = false;
      let marker: RoomMarker = 'none';
      let chasing = false;
      let hasLantern = false;

      if (inVisRoom) {
        fog = 'visible';
        walkable = true;
      } else if (inExpRoom) {
        fog = 'explored';
        walkable = true;
      }

      if (options?.specialCell && x === options.specialCell.x && y === options.specialCell.y) {
        fog = options.specialCell.fog;
        walkable = options.specialCell.walkable ?? true;
        marker = options.specialCell.marker as unknown as RoomMarker;
        chasing = options.specialCell.chasing ?? false;
        hasLantern = options.specialCell.hasLantern ?? false;
      }

      cells.push({ x, y, walkable, fog, marker, chasing, hasLantern });
    }
  }

  return {
    floor: options?.floor ?? 1,
    maxFloor: 5,
    floorTitle: '残灯外庭',
    width,
    height,
    playerX: 3,
    playerY: 3,
    turn: 1,
    exploredPct: 24,
    cells,
  };
}

function enterLiveDuoBattle(leadSpeciesId: string): UiViewModel {
  const starterParty: readonly StarterCreatureSpec[] = [{ speciesId: leadSpeciesId }];
  let run: RunState = createRun(20261130, { starterParty, content: CONTENT_PACK });
  const d = run.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const dirs = [
    { n: 'right' as const, dx: 1, dy: 0 },
    { n: 'left' as const, dx: -1, dy: 0 },
    { n: 'down' as const, dx: 0, dy: 1 },
    { n: 'up' as const, dx: 0, dy: -1 },
  ];
  const q: Array<{ x: number; y: number; path: Array<'up' | 'down' | 'left' | 'right'> }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set([`${d.playerPos.x},${d.playerPos.y}`]);
  let moves: Array<'up' | 'down' | 'left' | 'right'> = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      moves = cur.path;
      break;
    }
    for (const dir of dirs) {
      const nx = cur.x + dir.dx;
      const ny = cur.y + dir.dy;
      const k = `${nx},${ny}`;
      if (nx >= 0 && ny >= 0 && nx < d.width && ny < d.height && d.tiles[ny * d.width + nx] !== 'wall' && !seen.has(k)) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, dir.n] });
      }
    }
  }
  for (const mv of moves) {
    run = step(run, { type: 'move', dir: mv }, CONTENT_PACK);
    if (run.phase === 'battle') break;
  }

  const templateFoe = run.battle!.enemies[0]!;
  const duoRun: RunState = {
    ...run,
    battle: {
      ...run.battle!,
      enemies: [
        {
          ...templateFoe,
          uid: 'foe_front',
          speciesId: 'seal_stele',
          element: 'earth',
          row: 'front',
          hp: 90,
          maxHp: 90,
          shield: 12,
        },
        {
          ...templateFoe,
          uid: 'foe_back',
          speciesId: 'seal_slip',
          element: 'wood',
          row: 'back',
          hp: 70,
          maxHp: 90,
          shield: 10,
        },
      ],
    },
  };

  return projectRunStateToViewModel(duoRun, {
    content: CONTENT_PACK,
    selectedTargetIndex: 1,
  });
}

// =============================================================================
// 1. R45-2 [P1]: 1F Deuteranopia Minimap Explored Wall Rim Contrast
// =============================================================================

describe('R46-B Item 1 (R45-2 [P1]): 1F Minimap Explored Wall Rim Contrast >= 3.15:1 under Deuteranopia', () => {
  it('paints 1F explored wall rim at alpha=1.0 (withAlpha(borderStrong, 1)) clearing >= 3.15:1 Deuteranopia and >= 3.0:1 across all 4 vision modes', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    const spy = minimapCanvas.canvasSpy!;
    spy.reset();

    hud.update({ ...baseVm, dungeon: buildTestDungeon({ floor: 1 }) }, { isPreview: false });

    const expectedStroke = withAlpha(PALETTE.borderStrong, 1);
    const oldLowAlphaStroke = withAlpha(PALETTE.borderStrong, 0.92);

    const expStrokes = spy.strokes.filter((s) => s.strokeStyle === expectedStroke);
    expect(expStrokes, '1F explored wall rim must batch into 1 stroke using alpha=1.0').toHaveLength(1);
    expect(spy.strokes.some((s) => s.strokeStyle === oldLowAlphaStroke)).toBe(false);
    expect(spy.saveCount()).toBe(spy.restoreCount());
    expect(spy.maxShadowBlur()).toBe(0);
    expect(spy.nonFiniteCount()).toBe(0);

    // Composite alpha=1.0 stroke over 1F explored floor (bgPanel) & explored wall (inkMid)
    const parsed = parseColorRgba(expectedStroke);
    expect(parsed.alpha).toBe(1);
    const overFloorHex = compositeOver(parsed.rgb, parsed.alpha, PALETTE.bgPanel);
    const overWallHex = compositeOver(parsed.rgb, parsed.alpha, PALETTE.inkMid);

    // Deuteranopia contrast over 1F explored floor must cleanly exceed >= 3.15:1 (was 2.97:1 at 0.92)
    const deutanFloorRatio = contrastRatio(
      simulateMachadoHex(overFloorHex, MACHADO_DEUTAN),
      simulateMachadoHex(PALETTE.bgPanel, MACHADO_DEUTAN),
    );
    expect(deutanFloorRatio).toBeGreaterThanOrEqual(3.15);

    // All 4 vision modes vs 1F explored floor (bgPanel) and 1F abyss (bgAbyss) must clear >= 3.0:1
    for (const [label, matrix] of [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const) {
      const floorRatio = contrastRatio(
        simulateMachadoHex(overFloorHex, matrix),
        simulateMachadoHex(PALETTE.bgPanel, matrix),
      );
      const abyssRatio = contrastRatio(
        simulateMachadoHex(overWallHex, matrix),
        simulateMachadoHex(PALETTE.bgAbyss, matrix),
      );
      expect(floorRatio, `1F explored wall rim vs bgPanel [${label}]`).toBeGreaterThanOrEqual(3.0);
      expect(abyssRatio, `1F explored wall rim vs bgAbyss [${label}]`).toBeGreaterThanOrEqual(3.0);
    }
    expect(contrastRatio(overFloorHex, PALETTE.bgPanel)).toBeGreaterThanOrEqual(3.5);

    hud.destroy();
  });
});

// =============================================================================
// 2. R45-4 Seam (c) [P1]: Align Battle HUD pointerEvents Unlock to hudAlpha >= 1
// =============================================================================

describe('R46-B Item 2 (R45-4 Seam c [P1]): Battle HUD pointerEvents unlocks strictly at hudAlpha >= 1', () => {
  it('keeps bindingBar & battle coachStrip pointerEvents=none across [0.99, 1) and unlocks at the exact frame BattleEntranceDirector sets inputLocked=false', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });

    const baseBattleVm = enterLiveDuoBattle('echo_eave');
    const battleVmWithCoach: UiViewModel = {
      ...baseBattleVm,
      phase: 'battle',
      onboarding: {
        mode: 'battle_attack',
        stepTag: '战斗引导',
        text: '按 [J] 出招压低气血。',
        highlightAction: 'skill0',
      },
    };

    const bindingBar = activeDom.host.findByClass('nc-binding-bar')!;
    const coachStrip = activeDom.host.findByClass('nc-coach-strip')!;

    // Every alpha in [0.99, 1) must keep pointerEvents='none' and block skill inspect
    for (const lockedAlpha of [0.99, 0.991, 0.995, 0.999]) {
      hud.update(battleVmWithCoach, { battleHudAlpha: lockedAlpha });
      expect(bindingBar.hidden).toBe(false);
      expect(bindingBar.style.opacity).toBe(lockedAlpha.toFixed(3));
      expect(bindingBar.style.pointerEvents, `bindingBar must stay locked at alpha=${lockedAlpha}`).toBe('none');
      expect(coachStrip.hidden).toBe(false);
      expect(coachStrip.style.opacity).toBe(lockedAlpha.toFixed(3));
      expect(coachStrip.style.pointerEvents, `coachStrip must stay locked at alpha=${lockedAlpha}`).toBe('none');
      expect(hud.cycleSkillInspect!()).toBeNull();
    }

    // Exact unlock frame: hudAlpha === 1 clears inline opacity & pointerEvents immediately
    hud.update(battleVmWithCoach, { battleHudAlpha: 1 });
    expect(bindingBar.hidden).toBe(false);
    expect(bindingBar.style.opacity).toBe('');
    expect(bindingBar.style.pointerEvents).toBe('');
    expect(coachStrip.hidden).toBe(false);
    expect(coachStrip.style.opacity).toBe('');
    expect(coachStrip.style.pointerEvents).toBe('');
    expect(hud.cycleSkillInspect!()).toBe(0);

    // Frame-for-frame parity with BattleEntranceDirector across the arrival ramp
    const director = new BattleEntranceDirector();
    director.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 400, y: 300 },
      playerWorldPos: { x: 320, y: 300 },
      enemyName: '碑印兽',
      seed: 42,
    });
    let sawHighLockedAlpha = false;
    let sawUnlocked = false;
    for (let elapsed = 0; elapsed <= 1020; elapsed += 10) {
      if (elapsed > 0) {
        director.update(0.01);
      }
      const snap = director.getSnapshot();
      if (snap.renderScene !== 'battle') continue;
      hud.setBattleHudAlpha!(snap.hudAlpha);
      if (snap.inputLocked) {
        if (snap.hudAlpha >= 0.99 && snap.hudAlpha < 1) {
          sawHighLockedAlpha = true;
        }
        const hudIsNonInteractive = bindingBar.hidden || bindingBar.style.pointerEvents === 'none';
        expect(
          hudIsNonInteractive,
          `HUD must be non-interactive whenever director.inputLocked=true (hudAlpha=${snap.hudAlpha})`,
        ).toBe(true);
      } else {
        sawUnlocked = true;
        expect(bindingBar.hidden).toBe(false);
        expect(bindingBar.style.pointerEvents).toBe('');
      }
    }
    expect(sawHighLockedAlpha, 'director ramp must exercise [0.99, 1) locked window').toBe(true);
    expect(sawUnlocked).toBe(true);

    hud.destroy();
  });
});

// =============================================================================
// 3. R45-5 [P2]: Do Not Leak Undiscovered Vaults Under Fog of War
// =============================================================================

describe('R46-B Item 3 (R45-5 [P2]): Fog-of-war gating for 宝库 legend item', () => {
  it('hides 宝库 legend when vault cell is fog=hidden, reveals on fog=explored or fog=visible, and hides again once opened', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    // Step 0: Floor has a vault cell, but it is still hidden under fog of war -> 宝库 legend MUST stay hidden
    hud.update(
      {
        ...baseVm,
        dungeon: buildTestDungeon({
          floor: 3,
          specialCell: { x: 14, y: 14, fog: 'hidden', marker: 'vault' },
        }),
      },
      { isPreview: false },
    );
    const allLegendItems = activeDom.host.findAll((el) => el.classList.contains('nc-legend-item'));
    const vaultLegendItem = allLegendItems.find((el) => el.dataset.legendMarker === 'vault')!;
    expect(vaultLegendItem).toBeDefined();
    expect(vaultLegendItem.hidden, 'hidden vault must NOT leak 宝库 legend on Step 0').toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);

    // Discovered (fog='explored'): 宝库 legend reveals cleanly
    hud.update(
      {
        ...baseVm,
        dungeon: buildTestDungeon({
          floor: 3,
          specialCell: { x: 10, y: 9, fog: 'explored', marker: 'vault' },
        }),
      },
      { isPreview: false },
    );
    expect(vaultLegendItem.hidden, 'explored vault must reveal 宝库 legend').toBe(false);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(7);

    // Directly visible (fog='visible'): 宝库 legend remains visible
    hud.update(
      {
        ...baseVm,
        dungeon: buildTestDungeon({
          floor: 3,
          specialCell: { x: 4, y: 3, fog: 'visible', marker: 'vault' },
        }),
      },
      { isPreview: false },
    );
    expect(vaultLegendItem.hidden, 'visible vault must show 宝库 legend').toBe(false);

    // Opened vault (marker='none'): 宝库 legend hides cleanly again
    hud.update(
      {
        ...baseVm,
        dungeon: buildTestDungeon({
          floor: 3,
          specialCell: { x: 4, y: 3, fog: 'visible', marker: 'none' },
        }),
      },
      { isPreview: false },
    );
    expect(vaultLegendItem.hidden).toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);

    hud.destroy();
  });
});

// =============================================================================
// 4. mon-world 4-bit Marker Encoding in hashMinimapCells
// =============================================================================

describe('R46-B Item 4 (mon-world 4-bit hash): Bijective 4-bit marker hashing without fog/flag bit overlap', () => {
  it('invalidates minimap cache on every marker transition across all 15 markers (including trap/altar/elite/secret) and never collides with fog/lantern/chasing/walkable bits', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    const spy = minimapCanvas.canvasSpy!;

    const allMarkers = [
      'none',
      'encounter',
      'relic',
      'sanctuary',
      'exit',
      'boss',
      'entrance',
      'vault',
      'trap',
      'altar',
      'elite',
      'secret',
      'start',
      'shrine',
      'stairs',
    ] as const;

    // 1. Prime with 'none'
    const baseDungeon = buildTestDungeon({
      floor: 2,
      specialCell: { x: 4, y: 3, fog: 'visible', marker: 'none' },
    });
    hud.update({ ...baseVm, dungeon: baseDungeon }, { isPreview: false });

    // 2. Identical content in a fresh object must NOT trigger a redundant repaint
    spy.reset();
    hud.update(
      {
        ...baseVm,
        dungeon: buildTestDungeon({
          floor: 2,
          specialCell: { x: 4, y: 3, fog: 'visible', marker: 'none' },
        }),
      },
      { isPreview: false },
    );
    expect(spy.fillRects.length, 'identical cells must hit minimap hash cache').toBe(0);

    // 3. Every transition from previous marker -> next marker must invalidate hash & repaint
    for (let i = 1; i < allMarkers.length; i += 1) {
      const prevMarker = allMarkers[i - 1]!;
      const nextMarker = allMarkers[i]!;
      spy.reset();
      hud.update(
        {
          ...baseVm,
          dungeon: buildTestDungeon({
            floor: 2,
            specialCell: { x: 4, y: 3, fog: 'visible', marker: nextMarker },
          }),
        },
        { isPreview: false },
      );
      expect(
        spy.fillRects.length,
        `marker change '${prevMarker}' -> '${nextMarker}' must invalidate minimap hash`,
      ).toBeGreaterThan(0);
    }

    // 4. Every new 4-bit marker ('trap', 'altar', 'elite', 'secret') must NOT collide with 'none'
    for (const newMarker of ['trap', 'altar', 'elite', 'secret'] as const) {
      hud.update(
        {
          ...baseVm,
          dungeon: buildTestDungeon({
            floor: 2,
            specialCell: { x: 4, y: 3, fog: 'visible', marker: 'none' },
          }),
        },
        { isPreview: false },
      );
      spy.reset();
      hud.update(
        {
          ...baseVm,
          dungeon: buildTestDungeon({
            floor: 2,
            specialCell: { x: 4, y: 3, fog: 'visible', marker: newMarker },
          }),
        },
        { isPreview: false },
      );
      expect(
        spy.fillRects.length,
        `marker 'none' -> '${newMarker}' must invalidate minimap hash`,
      ).toBeGreaterThan(0);
    }

    // 5. High-bit marker ('secret' = 11) toggling fog / hasLantern / chasing / walkable must each invalidate hash
    hud.update(
      {
        ...baseVm,
        dungeon: buildTestDungeon({
          floor: 2,
          specialCell: { x: 4, y: 3, fog: 'visible', marker: 'secret', hasLantern: false, chasing: false, walkable: true },
        }),
      },
      { isPreview: false },
    );

    const flagMutations: Array<{ label: string; patch: Partial<{ fog: MinimapCellView['fog']; hasLantern: boolean; chasing: boolean; walkable: boolean }> }> = [
      { label: 'fog: visible -> explored', patch: { fog: 'explored' } },
      { label: 'hasLantern: false -> true', patch: { hasLantern: true } },
      { label: 'chasing: false -> true', patch: { chasing: true } },
      { label: 'walkable: true -> false', patch: { walkable: false } },
    ];
    for (const mut of flagMutations) {
      spy.reset();
      hud.update(
        {
          ...baseVm,
          dungeon: buildTestDungeon({
            floor: 2,
            specialCell: {
              x: 4,
              y: 3,
              fog: mut.patch.fog ?? 'visible',
              marker: 'secret',
              hasLantern: mut.patch.hasLantern ?? false,
              chasing: mut.patch.chasing ?? false,
              walkable: mut.patch.walkable ?? true,
            },
          }),
        },
        { isPreview: false },
      );
      expect(spy.fillRects.length, `secret cell mutation (${mut.label}) must invalidate hash`).toBeGreaterThan(0);
    }

    hud.destroy();
  });
});

// =============================================================================
// 5. LIVE-3 [P1]: Multi-Slot Back-Row Snipe Badge Across ALL Active Skill Slots
// =============================================================================

describe('R46-B Item 5 (LIVE-3 [P1]): Back-row snipe detection across ALL active skill slots', () => {
  it('detects back-snipe skills in slot [J], slot [K] (echo_bamboo), slot [L] (seal_jade), and multi-slot [J]/[K] (echo_string), while preserving R44 [J] phrasing', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onCycleTarget: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });

    const targetMeta = activeDom.host.findByClass('nc-binding-target-meta')!;

    // Case 1: Slot 0 only ([J] echo_bell on echo_eave) -> preserves exact R44 compact chip '后60%·越排满' & includes '[J] 越排满伤' in title/aria
    const vmEchoEave = enterLiveDuoBattle('echo_eave');
    hud.update(vmEchoEave, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60%·越排满 · 盾10`);
    expect(targetMeta.title).toContain('后排（单攻60% / 群攻85% / 越排100%）');
    expect(targetMeta.title).toContain('[J] 越排满伤');
    expect(targetMeta.getAttribute('aria-label')).toContain('[J] 越排满伤');

    // Case 2: Slot 1 only ([K] uni_jade_bolt on echo_bamboo) -> shows '[K] 越排满伤'
    const vmEchoBamboo = enterLiveDuoBattle('echo_bamboo');
    hud.update(vmEchoBamboo, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60%·[K] 越排满伤 · 盾10`);
    expect(targetMeta.title).toContain('后排（单攻60% / 群攻85% / 越排100%）');
    expect(targetMeta.title).toContain('[K] 越排满伤');
    expect(targetMeta.getAttribute('aria-label')).toContain('[K] 越排满伤');

    // Memoization check: identical re-update performs 0 redundant textContent writes
    const writesBefore = targetMeta.textContentWrites;
    hud.update(vmEchoBamboo, { isPreview: false });
    expect(targetMeta.textContentWrites).toBe(writesBefore);

    // Case 3: Slot 2 only ([L] uni_jade_bolt on seal_jade) -> shows '[L] 越排满伤'
    const vmSealJade = enterLiveDuoBattle('seal_jade');
    hud.update(vmSealJade, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60%·[L] 越排满伤 · 盾10`);
    expect(targetMeta.title).toContain('[L] 越排满伤');

    // Case 4: Multiple slots ([J]/[K] on echo_string) -> shows '[J]/[K] 越排满伤'
    const vmEchoString = enterLiveDuoBattle('echo_string');
    hud.update(vmEchoString, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60%·[J]/[K] 越排满伤 · 盾10`);
    expect(targetMeta.title).toContain('[J]/[K] 越排满伤');

    // Case 5: No back-snipe skill (corrode_moss) -> shows '后60%' with zero snipe claim
    const vmCorrodeMoss = enterLiveDuoBattle('corrode_moss');
    hud.update(vmCorrodeMoss, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60% · 盾10`);
    expect(targetMeta.title).not.toContain('越排满伤');

    // Case 6: Synthetic [K]/[L] multi-slot back-snipe & front-cleared override -> '后100%'
    const klSkills: readonly SkillSlotView[] = [
      { id: 'front_a', skillIndex: 0, keyHint: 'J', name: '前击', castable: true },
      { id: 'back_b', skillIndex: 1, keyHint: 'K', name: '越矢', rowTarget: 'back', castable: true },
      { id: 'back_c', skillIndex: 2, keyHint: 'L', name: '青竹截脉', rowTarget: 'back', castable: true },
    ];
    hud.update(
      {
        ...vmCorrodeMoss,
        battle: { ...vmCorrodeMoss.battle!, activeSkills: klSkills },
      },
      { isPreview: false },
    );
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60%·[K]/[L] 越排满伤 · 盾10`);
    expect(targetMeta.title).toContain('[K]/[L] 越排满伤');

    // Front cleared overrides snipe tag to '后100%' cleanly
    hud.update(
      {
        ...vmCorrodeMoss,
        battle: {
          ...vmCorrodeMoss.battle!,
          activeSkills: klSkills,
          foes: vmCorrodeMoss.battle!.foes.map((f) => (f.row === 'front' ? { ...f, hp: 0 } : f)),
        },
      },
      { isPreview: false },
    );
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后100% · 盾10`);
    expect(targetMeta.title).toContain('前排已清当前满伤100%');

    hud.destroy();
  });
});

// =============================================================================
// 6 & 7. LIVE-2 [P1] Copy Polish & LIVE-4 [P2] Pinned Condition Pill Guard
// =============================================================================

describe('R46-B Items 6 & 7 (LIVE-2 Copy Polish & LIVE-4 Condition Pill Pin Guard)', () => {
  it('uses 可择一启封 (never 可三选一启封) on empty relic bar and 夜墟小地图 (never 地牢小地图) on minimap aria-label', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const exploreVm = createPreviewViewModelSource('dungeon').getSnapshot();

    hud.update({ ...exploreVm, relics: [] }, { isPreview: false });

    const relicPanel = activeDom.host.findByClass('nc-relic-panel')!;
    const minimapPanel = activeDom.host.findByClass('nc-minimap-panel')!;

    expect(relicPanel.title).toContain('可择一启封');
    expect(relicPanel.title).not.toContain('三选一');
    expect(relicPanel.getAttribute('aria-label')).toContain('可择一启封');
    expect(relicPanel.getAttribute('aria-label')).not.toContain('三选一');

    expect(minimapPanel.getAttribute('aria-label')).toBe('夜墟小地图');
    expect(minimapPanel.getAttribute('aria-label')).not.toContain('地牢');

    // Static hygiene guard on src/ui/hud.ts
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    expect(hudSrc).not.toContain('地牢小地图');
    expect(hudSrc).not.toContain('可三选一启封');
    expect(hudSrc).not.toMatch(/#(?:FFFFFF|ffffff|000000)\b/);
    expect(hudSrc).not.toContain('Math.random');
    expect(hudSrc).not.toContain('shadowBlur');

    hud.destroy();
  });

  it('preserves fainted-lead recovery copy 需先换存活主战 pinned by r14/r24 when attempts > 0 and omits it when attempts === 0', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });

    const baseVm = enterLiveDuoBattle('corrode_moss');
    const condPill = activeDom.host.findByClass('nc-condition-pill')!;

    hud.update(
      {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          allies: baseVm.battle!.allies.map((a) => (a.isActive ? { ...a, hp: 0 } : a)),
          binding: {
            ...baseVm.battle!.binding!,
            conditionMet: true,
            bondConditionLabel: '敌方虚弱 ≥ 1',
            attemptsRemaining: 2,
          },
        },
      },
      { isPreview: false },
    );
    expect(condPill.textContent).toContain('需先换存活主战');
    expect(condPill.title).toContain('需先换存活主战');

    hud.update(
      {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          allies: baseVm.battle!.allies.map((a) => (a.isActive ? { ...a, hp: 0 } : a)),
          binding: {
            ...baseVm.battle!.binding!,
            conditionMet: true,
            bondConditionLabel: '敌方虚弱 ≥ 1',
            attemptsRemaining: 0,
          },
        },
      },
      { isPreview: false },
    );
    expect(condPill.textContent).not.toContain('需先换存活主战');

    hud.destroy();
  });
});
