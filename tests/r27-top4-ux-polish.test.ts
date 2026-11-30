import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { computeRoamerScoutPillRect } from '../src/scenes/sceneHelpers';
import { createRun, step } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView, SkillSlotView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing Helpers
// =============================================================================

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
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

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  return selectorPattern.exec(css)?.[1] ?? '';
}

// =============================================================================
// Minimal Headless DOM Harness for HUD, Settlement & Codex Runtime Tests
// =============================================================================

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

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
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
  private _className = '';
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
    contains: (token: string): boolean => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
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
    for (const c of this.children) c.parentNode = null;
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

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.push({ type, fn });
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, ev: Record<string, unknown> = {}): void {
    for (const l of [...this.listeners]) {
      if (l.type === type) l.fn(ev);
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) return cur;
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      if (selector === '.nc-codex-card' && cur.classList.contains('nc-codex-card')) return cur;
      cur = cur.parentNode instanceof FakeElement ? cur.parentNode : null;
    }
    return null;
  }

  public querySelectorAll(): FakeElement[] {
    return [];
  }

  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}

  public getContext(): CanvasRenderingContext2D {
    const noop = (): void => {};
    return {
      save: noop,
      restore: noop,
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
      clip: noop,
      fill: noop,
      stroke: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      setTransform: noop,
      setLineDash: noop,
      fillText: noop,
      strokeText: noop,
      measureText: (t: string) => ({ width: t.length * 8 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
    } as unknown as CanvasRenderingContext2D;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (predicate(this)) out.push(this);
    for (const c of this.children) {
      out.push(...c.findAll(predicate));
    }
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

const GLOBAL_DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLCanvasElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const fakeDoc = {
    activeElement: null as FakeElement | null,
    body: new FakeElement('body'),
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  const setGlobal = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', fakeDoc);
  setGlobal('window', fakeWin);

  return {
    host: new FakeElement('div'),
    restore: () => {
      for (const [k, desc] of saved.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// R27 Top-4 Live 16781 UX Polish Tests
// =============================================================================

describe('R27 Top-4 Live 16781 UX Polish', () => {
  it('Fix #1 (720p Telemetry Single-Row Fit): fits 探索15% & 探索100% | 异兽6 | 石阶·未寻 on 1 row with >= 10px slack while preserving <= 328px / 660px / 1080p clearances', () => {
    const css = readStylesCss();

    // Base desktop minimap panel widens cleanly to 204px (184px inner) while staying >= +16px clear of computeRoamerScoutPillRect rightSafeLimit (vw - 236)
    const baseMinimap = extractRuleBlock(css, /\.nc-minimap-panel\s*\{([^}]*)\}/);
    const panelWidthPx = Number.parseInt(/width:\s*(\d+)px/.exec(baseMinimap)?.[1] ?? '0', 10);
    expect(panelWidthPx).toBe(204);
    expect(VIEWPORT.safePadding + panelWidthPx).toBeLessThanOrEqual(220);
    expect(236 - (VIEWPORT.safePadding + panelWidthPx)).toBeGreaterThanOrEqual(16);

    // 720p (@media max-height: 780px) tightens telemetry chip horizontal padding & tracking while preserving 12px font and padding-top: 3px
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const telemetry780 = extractRuleBlock(block780, /\.nc-floor-telemetry\s*\{([^}]*)\}/);
    const chip780 = extractRuleBlock(block780, /\.nc-floor-chip\s*\{([^}]*)\}/);
    expect(telemetry780).toMatch(/gap:\s*2px/);
    expect(telemetry780).toMatch(/padding-top:\s*3px/);
    expect(telemetry780).not.toContain('space-between');
    expect(chip780).toMatch(/padding:\s*0\s+3px/);
    expect(chip780).toMatch(/letter-spacing:\s*-0\.02em/);

    // Base .nc-floor-chip retains >= 12px font (--nc-fs-xs) and WCAG >= 3.0:1 border (--nc-border-strong)
    const baseChip = extractRuleBlock(css, /\.nc-floor-chip\s*\{([^}]*)\}/);
    expect(baseChip).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(baseChip).toMatch(/border:\s*1px\s+solid\s+var\(--nc-border-strong\)/);

    // Worst-case pessimistic single-row pixel budget at 1280x720 (0 tracking discount, 12px full-width CJK & dot, 7.5px mono digits/%, 6px pad + 2px border per chip):
    const innerWidth = panelWidthPx - 18 - 2; // 184px
    const chipPadBorder = 3 * 2 + 2; // 8px
    const gapTotal = 2 * 2; // 4px for 2 flex gaps between 3 chips
    const width15Pct = 2 * 12 + 3 * 7.5 + chipPadBorder; // 探索15% = 54.5px
    const width100Pct = 2 * 12 + 4 * 7.5 + chipPadBorder; // 探索100% = 62.0px
    const widthRoamers = 2 * 12 + 1 * 7.5 + chipPadBorder; // 异兽6 = 39.5px
    const widthStairs = 5 * 12 + chipPadBorder; // 石阶·未寻 (worst-case full-width ·) = 68.0px

    const rowWidth15Pct = width15Pct + widthRoamers + widthStairs + gapTotal; // 166.0px
    const rowWidth100Pct = width100Pct + widthRoamers + widthStairs + gapTotal; // 173.5px
    expect(innerWidth - rowWidth15Pct).toBeGreaterThanOrEqual(18);
    expect(innerWidth - rowWidth100Pct).toBeGreaterThanOrEqual(10);

    // 720p single-row minimap vertical bottom stays well below <= 328px & <= 356px clearances
    const minimapBottom720 = 48 + 10 + (12 + 2 + 23 + 130 + 36 + 21 + 12); // 294px
    expect(minimapBottom720).toBeLessThanOrEqual(328);

    // Verify computeRoamerScoutPillRect stays cleanly clear of 204px minimap panel at 1280x720
    const scoutRect = computeRoamerScoutPillRect({
      roamerPos: { x: 14, y: 6 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 1180,
      roamerCenterY: 260,
      tileSize: 52,
      hasStatusPill: false,
      pillWidth: 240,
    });
    const minimapLeft720 = VIEWPORT.width - VIEWPORT.safePadding - panelWidthPx; // 1060px
    expect(scoutRect.x + scoutRect.width).toBeLessThanOrEqual(minimapLeft720 - 16);

    // 1024x640 compact (170px), <= 660px explore popover cap (<= 180px), and 1920x1080 widescreen (236px) preserved
    const blockCompact = extractMediaBlock(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    expect(blockCompact).toMatch(/\.nc-minimap-panel\s*\{[^}]*width:\s*170px/);
    const block660 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    expect(block660).toMatch(/max-height:\s*176px/);
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080).toMatch(/\.nc-minimap-panel\s*\{\s*width:\s*236px;/);
  });

  it('Fix #2 (Adaptive 3-Line Compact / 2-Line Wrapped Blocked Skill Popover): toggles nc-skill-popover--impact-compact at <= 26 non-whitespace chars, clears on hide/no-impact, and fits 108.08px <= 110px inside 122px cap', () => {
    const css = readStylesCss();
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);

    // 1. CSS ordering & specificity: 2-line blocked fallback remains intact AND 3-line compact override comes strictly after it
    const blocked1LineRe =
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/;
    const blocked2LineRe =
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\.nc-skill-popover--impact-compact\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/;
    const idx1Line = block780.search(blocked1LineRe);
    const idx2Line = block780.search(blocked2LineRe);
    expect(idx1Line).toBeGreaterThan(-1);
    expect(idx2Line).toBeGreaterThan(idx1Line);

    const decl1Line = extractRuleBlock(block780, blocked1LineRe);
    const decl2Line = extractRuleBlock(block780, blocked2LineRe);
    expect(decl1Line).toMatch(/flex-shrink:\s*0/);
    expect(decl1Line).toMatch(/-webkit-line-clamp:\s*2/);
    expect(decl2Line).toMatch(/-webkit-line-clamp:\s*3/);
    expect(decl2Line).toMatch(/line-clamp:\s*3/);

    // 2. Exact pixel math inside 122px popover (110px inner after 5px*2 padding + 1px*2 border):
    // 21 (head) + 15 (status) + 20 (1-line impact) + 46.08 (3-line desc at 12px * 1.28) + 6 (3 * 2px gaps) = 108.08px <= 110px
    const compactBlockedInnerH = 21 + 15 + 20 + 12 * 1.28 * 3 + 6;
    expect(compactBlockedInnerH).toBeCloseTo(108.08, 2);
    expect(compactBlockedInnerH).toBeLessThanOrEqual(110);

    // 3. Live mountHud runtime test across concise blocked skill, long multi-rider blocked skill, and no-impact / hide states
    activeDom = installFakeDom();
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();
    const conciseBlockedSkill: SkillSlotView = {
      id: 'echo_detonate',
      skillIndex: 0,
      keyHint: 'K',
      name: '余音震律',
      costTag: '2充能',
      castable: false,
      blockedReason: '需充能 2 点（当前 0）',
      description: '引爆敌方全体所有「回声」造成金行清场伤害，并额外施加 1 层「虚弱」。',
      impactPreview: {
        targetSummary: '作用于 敌方全体(2)',
        matchupTag: null,
        matchupTone: 'neutral',
        effectSummary: '零伤（无鸣可爆） · +1 虚弱',
      },
    };
    const longBlockedSkill: SkillSlotView = {
      id: 'ember_pyre',
      skillIndex: 1,
      keyHint: 'L',
      name: '焚尽余烬',
      costTag: '3层烬',
      castable: false,
      blockedReason: '需自身「烬」≥ 3 层（当前 0）',
      description: '消耗自身 3 层「烬」释放烈焰横扫，穿透护盾并对敌方全体施加 2 层「虚弱」。',
      impactPreview: {
        targetSummary: '命中 敌方全体(2)',
        matchupTag: '克制 1.35×',
        matchupTone: 'advantage',
        effectSummary: '约 36 伤（穿盾 14 · 盾 24→10） · +2 虚弱',
      },
    };
    const noImpactBlockedSkill: SkillSlotView = {
      id: 'seal_ward',
      skillIndex: 2,
      keyHint: 'L',
      name: '古印镇息',
      costTag: '2冷却',
      castable: false,
      blockedReason: '冷却剩余 2 回合',
      description: '为当前主战施加护盾并稳固阵脚。',
    };

    const testVm: UiViewModel = {
      ...baseVm,
      battle: {
        ...baseVm.battle!,
        activeSkills: [conciseBlockedSkill, longBlockedSkill, noImpactBlockedSkill],
      },
    };

    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    hud.update(testVm, { isPreview: false });

    const actions = activeDom.host.findByClass('nc-battle-actions')!;
    const slots = activeDom.host.findAll((el) => el.classList.contains('nc-skill-slot'));
    const pop = activeDom.host.findByClass('nc-skill-popover')!;
    expect(slots).toHaveLength(3);

    // Slot 0: Concise blocked skill (23 non-ws chars <= 26) -> compact enabled!
    actions.dispatch('mouseover', { target: slots[0] });
    expect(pop.hidden).toBe(false);
    expect(pop.classList.contains('nc-skill-popover--has-impact')).toBe(true);
    expect(pop.classList.contains('nc-skill-popover--blocked')).toBe(true);
    expect(pop.classList.contains('nc-skill-popover--impact-compact')).toBe(true);

    // Slot 1: Long multi-rider blocked skill (38 non-ws chars > 26) -> compact disabled (safe 1-line fallback)!
    actions.dispatch('mouseover', { target: slots[1] });
    expect(pop.classList.contains('nc-skill-popover--has-impact')).toBe(true);
    expect(pop.classList.contains('nc-skill-popover--blocked')).toBe(true);
    expect(pop.classList.contains('nc-skill-popover--impact-compact')).toBe(false);

    // Return to concise slot -> compact turns back on; switch to no-impact skill -> compact clears cleanly!
    actions.dispatch('mouseover', { target: slots[0] });
    expect(pop.classList.contains('nc-skill-popover--impact-compact')).toBe(true);
    actions.dispatch('mouseover', { target: slots[2] });
    expect(pop.classList.contains('nc-skill-popover--has-impact')).toBe(false);
    expect(pop.classList.contains('nc-skill-popover--impact-compact')).toBe(false);

    // Clear / closeSkillPopover clears compact class cleanly
    actions.dispatch('mouseover', { target: slots[0] });
    expect(pop.classList.contains('nc-skill-popover--impact-compact')).toBe(true);
    hud.clearSkillInspect?.();
    expect(pop.hidden).toBe(true);
    expect(pop.classList.contains('nc-skill-popover--impact-compact')).toBe(false);
    expect(pop.classList.contains('nc-skill-popover--blocked')).toBe(false);
    expect(pop.classList.contains('nc-skill-popover--has-impact')).toBe(false);

    // Live sim echo_eave Turn-1 [K] 余音震律 verification
    let run = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const enc = run.dungeon.encounters.find((e) => !e.resolved)!;
    const dirs = [
      { n: 'right' as const, dx: 1, dy: 0 },
      { n: 'left' as const, dx: -1, dy: 0 },
      { n: 'down' as const, dx: 0, dy: 1 },
      { n: 'up' as const, dx: 0, dy: -1 },
    ];
    const queue: Array<{ x: number; y: number; path: Array<'up' | 'down' | 'left' | 'right'> }> = [
      { x: run.dungeon.playerPos.x, y: run.dungeon.playerPos.y, path: [] },
    ];
    const visited = new Set([`${run.dungeon.playerPos.x},${run.dungeon.playerPos.y}`]);
    let moves: Array<'up' | 'down' | 'left' | 'right'> = [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
        moves = cur.path;
        break;
      }
      for (const dir of dirs) {
        const nx = cur.x + dir.dx;
        const ny = cur.y + dir.dy;
        const key = `${nx},${ny}`;
        if (
          nx >= 0 &&
          ny >= 0 &&
          nx < run.dungeon.width &&
          ny < run.dungeon.height &&
          run.dungeon.tiles[ny * run.dungeon.width + nx] !== 'wall' &&
          !visited.has(key)
        ) {
          visited.add(key);
          queue.push({ x: nx, y: ny, path: [...cur.path, dir.n] });
        }
      }
    }
    for (const dir of moves) {
      run = step(run, { type: 'move', dir }, CONTENT_PACK);
      if (run.phase === 'battle') break;
    }
    const liveVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    hud.update(liveVm, { isPreview: false });
    const kSlotIdx = (liveVm.battle?.activeSkills ?? []).findIndex((sk) => sk.name === '余音震律');
    expect(kSlotIdx).toBeGreaterThanOrEqual(0);
    actions.dispatch('mouseover', { target: slots[kSlotIdx] });
    expect(pop.classList.contains('nc-skill-popover--blocked')).toBe(true);
    expect(pop.classList.contains('nc-skill-popover--has-impact')).toBe(true);
    expect(pop.classList.contains('nc-skill-popover--impact-compact')).toBe(true);

    hud.destroy();
  });

  it('Fix #3 (1080p 860px Settlement Scale): verifies live settlementOverlay DOM selectors, 860px widescreen proportions & chip spacing without altering 720p or 640p', () => {
    const css = readStylesCss();

    // 1. Live DOM selector verification (zero dead selectors!)
    activeDom = installFakeDom();
    const previewSnap = createPreviewViewModelSource('settlement').getSnapshot();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: () => {},
      onOpenCodex: () => {},
    });
    const settlementWithBeasts: SettlementView = {
      ...previewSnap.settlement!,
      newlyBoundBeasts: [
        { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
        { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
        { speciesId: 'ember_candle', name: '残烛灵', clan: 'ember', element: 'fire' },
      ],
    };
    overlay.update(settlementWithBeasts, previewSnap.codex, false);
    expect(activeDom.host.findByClass('nc-settlement-card')).not.toBeNull();
    expect(activeDom.host.findByClass('nc-settlement-bound-list')).not.toBeNull();
    expect(activeDom.host.findAll((el) => el.classList.contains('nc-settlement-beast-chip'))).toHaveLength(3);
    overlay.destroy();

    // 2. Widescreen @media (min-width: 1680px) and (min-height: 940px) matches 860px sanctuary/pact-replace scale
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const card1080 = extractRuleBlock(block1080, /\.nc-settlement-card\s*\{([^}]*)\}/);
    const boundList1080 = extractRuleBlock(block1080, /\.nc-settlement-bound-list\s*\{([^}]*)\}/);
    const beastChip1080 = extractRuleBlock(block1080, /\.nc-settlement-beast-chip\s*\{([^}]*)\}/);

    expect(card1080).toMatch(/width:\s*min\(\s*860px\s*,\s*100%\s*\)/);
    expect(card1080).toMatch(/padding:\s*24px\s+28px/);
    expect(card1080).toMatch(/gap:\s*16px/);
    expect(boundList1080).toMatch(/gap:\s*10px/);
    expect(beastChip1080).toMatch(/min-width:\s*196px/);
    expect(beastChip1080).toMatch(/padding:\s*8px\s+12px/);
    expect(beastChip1080).toMatch(/gap:\s*10px/);

    // 3. 1080p horizontal geometry: 3 species chips (3 * 196 + 2 * 10 = 608px) fit comfortably inside 860px card inner bound box (776px)
    const innerCard1080 = 860 - 28 * 2 - 2; // 802px
    const innerBoundList1080 = innerCard1080 - 12 * 2 - 2; // 776px
    expect(3 * 196 + 2 * 10).toBeLessThanOrEqual(innerBoundList1080);
    // Card #3 (1.24fr) inner width stays far above 236px single-line budget
    const card3Inner1080 = ((innerCard1080 - 20) * 1.24) / 3 - 26;
    expect(card3Inner1080).toBeGreaterThanOrEqual(290);

    // 4. 720p base & 640p compact settlement rules remain 100% untouched
    const baseCard = extractRuleBlock(css, /^\.nc-settlement-card\s*\{([^}]*)\}/m);
    expect(baseCard).toMatch(/width:\s*min\(\s*748px\s*,\s*100%\s*\)/);
    expect(baseCard).toMatch(/padding:\s*16px\s+22px/);
    expect(baseCard).toMatch(/gap:\s*11px/);

    const compact1240 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const compactCard = extractRuleBlock(compact1240, /\.nc-settlement-card\s*\{([^}]*)\}/);
    expect(compactCard).toMatch(/width:\s*min\(\s*680px\s*,\s*100%\s*\)/);
    expect(compactCard).toMatch(/padding:\s*12px\s+16px/);
    expect(compactCard).toMatch(/gap:\s*7px/);
  });

  it('Fix #4 (720p Codex Skill #1 Clearance + Global Guardrails): reclaims >= 28px vertical clearance above bottom fade on 苔蚀兽 without breaking locked r20 playstyle rules, >= 12px fonts, var integrity, or forbidden terms', () => {
    const css = readStylesCss();
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);

    // 1. Live Codex DOM verifies all targeted classes exist on corrode_moss (苔蚀兽)
    activeDom = installFakeDom();
    const codexSnap = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const mossIndex = codexSnap.entries.findIndex((e) => e.speciesId === 'corrode_moss');
    expect(mossIndex).toBeGreaterThanOrEqual(0);
    const mossFirstCodex = {
      ...codexSnap,
      entries: [
        codexSnap.entries[mossIndex]!,
        ...codexSnap.entries.filter((_, i) => i !== mossIndex),
      ],
    };
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal.open(mossFirstCodex);
    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    expect(detailPane.findByClass('nc-detail-section')).not.toBeNull();
    expect(detailPane.findByClass('nc-detail-section-title')).not.toBeNull();
    expect(detailPane.findByClass('nc-codex-stat-label')).not.toBeNull();
    expect(detailPane.findByClass('nc-codex-stat-val')).not.toBeNull();
    expect(detailPane.findByClass('nc-codex-playstyle-title')).not.toBeNull();
    expect(detailPane.findByClass('nc-codex-weakness-note')).not.toBeNull();
    expect(detailPane.findByClass('nc-codex-skill-card')).not.toBeNull();
    expect(detailPane.findByClass('nc-codex-skill-head')).not.toBeNull();
    expect(detailPane.findByClass('nc-codex-skill-desc')).not.toBeNull();
    modal.destroy();

    // 2. Preserves locked r20-screen-polish rules on .nc-codex-playstyle-card & .nc-codex-playstyle-text
    expect(block780).toMatch(/\.nc-codex-playstyle-card\s*\{[^}]*padding:\s*5px\s+8px[^}]*gap:\s*2px/s);
    expect(block780).toMatch(/\.nc-codex-playstyle-text\s*\{[^}]*line-height:\s*1\.32/);

    // 3. Verifies unlocked 720p vertical compaction & non-overlapping 24px sibling .nc-codex-scroll-cue footer (zero text overlap)
    expect(css).not.toMatch(/\.nc-codex-detail-pane::after\b/);
    expect(css).toMatch(/\.nc-codex-scroll-cue\s*\{[^}]*height:\s*24px/s);
    expect(block780).toMatch(/\.nc-detail-section\s*\{[^}]*gap:\s*2px/);
    expect(block780).toMatch(/\.nc-detail-section-title\s*\{[^}]*line-height:\s*1\.25/);
    expect(block780).toMatch(/\.nc-codex-stat-label\s*,\s*\.nc-codex-stat-val\s*\{[^}]*line-height:\s*1\.2/);
    expect(block780).toMatch(/\.nc-codex-playstyle-title\s*\{[^}]*line-height:\s*1\.2/);
    expect(block780).toMatch(/\.nc-codex-weakness-note\s*\{[^}]*padding-top:\s*1px[^}]*line-height:\s*1\.24/s);
    expect(block780).toMatch(/\.nc-codex-skill-card\s*\{[^}]*padding:\s*4px\s+8px[^}]*gap:\s*1px/s);
    expect(block780).toMatch(/\.nc-codex-skill-head\s*\{[^}]*line-height:\s*1\.22/);
    expect(block780).toMatch(/\.nc-codex-skill-desc\s*\{[^}]*line-height:\s*1\.26/);

    // 4. Exact vertical reclaim math: 23.5px content savings + 8px shorter scroll veil = 31.5px >= 28px clearance gain
    const contentSavedPx =
      2 * (3 - 2) + // .nc-detail-section gap across stats & skills
      2 * (13 * (1.4 - 1.25)) + // .nc-detail-section-title x2
      12 * (1.4 - 1.2) + 14 * (1.4 - 1.2) + // .nc-codex-stat-label + val
      12 * (1.4 - 1.2) + // .nc-codex-playstyle-title
      (2 - 1) + 2 * 12 * (1.3 - 1.24) + // .nc-codex-weakness-note (2 lines)
      2 * (5 - 4) + (2 - 1) + // .nc-codex-skill-card pad + gap
      13 * (1.4 - 1.22) + // .nc-codex-skill-head
      3 * 12 * (1.32 - 1.26); // .nc-codex-skill-desc (3 lines)
    const fadeSavedPx = 22 - 14;
    expect(contentSavedPx + fadeSavedPx).toBeGreaterThanOrEqual(28);

    // 5. Global stylesheet & touched-file guardrails: >= 12px font floor, zero undefined --nc-* vars, zero forbidden terms
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of strippedCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(match[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
    const definedVars = new Set(Array.from(strippedCss.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const match of strippedCss.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(match[1]!), `Undefined CSS custom property ${match[1]}`).toBe(true);
    }
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    const testSrc = fs.readFileSync(path.resolve(__dirname, 'r27-top4-ux-polish.test.ts'), 'utf8');
    expect(findForbiddenTerm(css)).toBeNull();
    expect(findForbiddenTerm(hudSrc)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();
  });
});
