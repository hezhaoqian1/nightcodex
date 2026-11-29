import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { PALETTE } from '../src/render/palette';
import { createRun, step } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

class StubEl {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubEl[] = [];
  public parentNode: StubEl | null = null;
  public readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
  private _className = '';
  private _textContent = '';
  public readonly canvasSpy: {
    alphasAtRoomDraw: number[];
    strokeStyles: string[];
  } = { alphasAtRoomDraw: [], strokeStyles: [] };

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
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

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }
  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    this._className = v;
  }
  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this._textContent = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }
  public appendChild<T extends StubEl>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public replaceChildren(...nodes: StubEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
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
  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  public closest(selector: string): StubEl | null {
    let cur: StubEl | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) return cur;
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }
  public focus(): void {}
  public blur(): void {}
  public getContext(): CanvasRenderingContext2D {
    let alpha = 1;
    let strokeStyle = '';
    const stack: number[] = [];
    const spy = this.canvasSpy;
    return {
      get globalAlpha() {
        return alpha;
      },
      set globalAlpha(v: number) {
        alpha = v;
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: string) {
        strokeStyle = String(v);
      },
      fillStyle: '',
      lineWidth: 1,
      save() {
        stack.push(alpha);
      },
      restore() {
        alpha = stack.pop() ?? 1;
      },
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      clip() {},
      fill() {
        if (alpha < 0.99 && alpha > 0.5) {
          spy.alphasAtRoomDraw.push(alpha);
        }
      },
      stroke() {
        if (alpha < 0.99 && alpha > 0.5) {
          spy.alphasAtRoomDraw.push(alpha);
        }
        if (strokeStyle) spy.strokeStyles.push(strokeStyle);
      },
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      fillText() {},
      strokeText() {},
      measureText: (t: string) => ({ width: t.length * 10 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
  }
  public findAll(pred: (el: StubEl) => boolean): StubEl[] {
    const out: StubEl[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
  public findByClass(cls: string): StubEl | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }
}

function extractMediaBlock(css: string, headerRe: RegExp): string {
  const m = headerRe.exec(css);
  if (!m || m.index === undefined) return '';
  const open = css.indexOf('{', m.index);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return '';
}

function extractLastMediaBlock(css: string, headerRe: RegExp): string {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  let lastIdx = -1;
  let m: RegExpExecArray | null = null;
  while ((m = re.exec(css)) !== null) lastIdx = m.index;
  if (lastIdx < 0) return '';
  const open = css.indexOf('{', lastIdx);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return '';
}

describe('R24 Deep Audit Fixes (UI Layout, Clarity & Minimap CVD Contrast)', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

  function installDomStub(): StubEl {
    const keys = [
      'window',
      'document',
      'HTMLElement',
      'HTMLButtonElement',
      'HTMLCanvasElement',
      'Element',
      'Node',
    ] as const;
    for (const key of keys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const fakeDoc = {
      activeElement: null,
      body: new StubEl('body'),
      createElement: (tag: string) => new StubEl(tag),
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
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('Node', StubEl);
    setGlobal('Element', StubEl);
    setGlobal('HTMLElement', StubEl);
    setGlobal('HTMLButtonElement', StubEl);
    setGlobal('HTMLCanvasElement', StubEl);
    setGlobal('document', fakeDoc);
    setGlobal('window', fakeWin);
    return new StubEl('div');
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, desc);
    }
    savedGlobals.clear();
  });

  function makeLiveBattleVm(): UiViewModel {
    let run = createRun(3, {
      starterParty: [
        { speciesId: 'ember_candle' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'echo_eave' },
      ],
      content: CONTENT_PACK,
    });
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
      const c = q.shift()!;
      if (Math.abs(c.x - enc.pos.x) + Math.abs(c.y - enc.pos.y) <= 1) {
        moves = c.path;
        break;
      }
      for (const dir of dirs) {
        const nx = c.x + dir.dx;
        const ny = c.y + dir.dy;
        const k = `${nx},${ny}`;
        if (
          nx >= 0 &&
          ny >= 0 &&
          nx < d.width &&
          ny < d.height &&
          d.tiles[ny * d.width + nx] !== 'wall' &&
          !seen.has(k)
        ) {
          seen.add(k);
          q.push({ x: nx, y: ny, path: [...c.path, dir.n] });
        }
      }
    }
    for (const mv of moves) {
      run = step(run, { type: 'move', dir: mv }, CONTENT_PACK);
      if (run.phase === 'battle') break;
    }
    return projectRunStateToViewModel(run, { content: CONTENT_PACK });
  }

  it('R24-01 (P1): wraps castable Track E impact previews at 720p via --blocked class guard and sets aria-description on skill triggers', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact:not\(\.nc-skill-popover--blocked\)\s+\.nc-skill-popover-impact\s*\{[^}]*flex-wrap:\s*wrap/,
    );
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact:not\(\.nc-skill-popover--blocked\)\s+\.nc-skill-impact-effect\s*\{[^}]*white-space:\s*normal/,
    );

    const host = installDomStub();
    const vm = makeLiveBattleVm();
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    hud.update(vm);

    const actions = host.findByClass('nc-battle-actions')!;
    const slots = host.findAll((el) => el.classList.contains('nc-skill-slot'));
    const castableSlot = slots.find((s) => !s.classList.contains('nc-skill-slot--disabled'))!;
    const blockedSlot = slots.find((s) => s.classList.contains('nc-skill-slot--disabled'))!;

    const pop = host.findByClass('nc-skill-popover')!;
    actions.dispatch('mouseover', { target: castableSlot });
    expect(pop.classList.contains('nc-skill-popover--blocked')).toBe(false);

    actions.dispatch('mouseover', { target: blockedSlot });
    expect(pop.classList.contains('nc-skill-popover--blocked')).toBe(true);

    const btn0 = castableSlot.children[0]!;
    expect(btn0.getAttribute('aria-description')).toBe(btn0.title);
    hud.destroy();
  });

  it('R24-02 (P1): converts narrow/compact .nc-coach-strip--battle to full-width 2-row grid and caps 680p .nc-relic-popover at 122px to clear back-row enemy mini-plates', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const block1240 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(block1240).toMatch(/\.nc-coach-strip--battle\s*\{[^}]*display:\s*grid/);
    expect(block1240).toMatch(
      /\.nc-coach-strip--battle\s*\{[^}]*grid-template-columns:\s*minmax\(\s*0\s*,\s*1fr\s*\)\s+auto/,
    );
    expect(block1240).toMatch(/\.nc-coach-strip--battle\s+\.nc-coach-text\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);

    const block680Only = extractLastMediaBlock(css, /@media\s*\(\s*max-height:\s*680px\s*\)/);
    expect(block680Only).toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*122px/);
  });

  it('R24-03 (P1): wraps dense 6-button .nc-battle-actions on <=1120px/680p and tightens dense button tracking at 720p to protect cost/blocked/row suffixes', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-battle-actions--dense\s+\.nc-battle-action-btn\s*\{[^}]*letter-spacing:\s*-0\.015em/);
    const trailing1120 = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(trailing1120).toMatch(/\.nc-battle-actions--dense\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it('R24-04 (P1): wraps [P] pact button in .nc-pact-slot with explicit disabled tooltips & non-contradictory copy when active ally is fainted, attempts are 0, or condition is unmet', () => {
    const host = installDomStub();
    const baseVm = makeLiveBattleVm();
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });

    // Case 1: conditionMet === true, active ally FAINTED (hp = 0)
    const faintedActiveVm: UiViewModel = {
      ...baseVm,
      battle: {
        ...baseVm.battle!,
        allies: baseVm.battle!.allies.map((a) => (a.isActive ? { ...a, hp: 0 } : a)),
        binding: {
          ...baseVm.battle!.binding!,
          conditionMet: true,
          bondConditionLabel: '敌方虚弱 ≥ 1',
          attemptsRemaining: 3,
        },
      },
    };
    hud.update(faintedActiveVm);
    const pactSlot = host.findByClass('nc-pact-slot');
    const pactBtn = host.findByClass('nc-battle-action-btn--pact')!;
    const condPill = host.findByClass('nc-condition-pill')!;
    expect(pactSlot, 'pactBtn must be wrapped in .nc-pact-slot so hover works while disabled').not.toBeNull();
    expect(pactSlot!.classList.contains('nc-pact-slot--disabled')).toBe(true);
    expect(pactBtn.disabled).toBe(true);
    expect(pactBtn.textContent).toBe('[P] 需先换阵');
    expect(pactBtn.title).toContain('主战已倒下');
    expect(pactBtn.title).not.toContain('按 [P] 对');
    expect(pactSlot!.title).toBe(pactBtn.title);
    expect(condPill.textContent).toContain('需先换存活主战');

    // Case 2: active ally alive, attemptsRemaining === 0
    const exhaustedVm: UiViewModel = {
      ...baseVm,
      battle: {
        ...baseVm.battle!,
        binding: {
          ...baseVm.battle!.binding!,
          conditionMet: true,
          attemptsRemaining: 0,
        },
      },
    };
    hud.update(exhaustedVm);
    expect(pactBtn.disabled).toBe(true);
    expect(pactBtn.textContent).toBe('[P] 结契次数耗尽');
    expect(pactBtn.title).toContain('次数已耗尽');
    expect(pactBtn.title).not.toContain('按 [P] 对');
    expect(pactSlot!.title).toBe(pactBtn.title);

    // Case 3: active ally alive, conditionMet === false
    const unmetVm: UiViewModel = {
      ...baseVm,
      battle: {
        ...baseVm.battle!,
        binding: {
          ...baseVm.battle!.binding!,
          conditionMet: false,
          bondConditionLabel: '敌方护盾归零',
          attemptsRemaining: 3,
        },
      },
    };
    hud.update(unmetVm);
    expect(pactBtn.disabled).toBe(true);
    expect(pactBtn.title).toContain('尚未满足结契条件');
    expect(pactBtn.title).toContain('敌方护盾归零');
    expect(pactSlot!.title).toBe(pactBtn.title);

    // Case 4: enabled pact clears disabled slot wrapper class & title and restores actionable tooltip
    const enabledVm: UiViewModel = {
      ...baseVm,
      battle: {
        ...baseVm.battle!,
        binding: {
          ...baseVm.battle!.binding!,
          conditionMet: true,
          attemptsRemaining: 2,
        },
      },
    };
    hud.update(enabledVm);
    expect(pactBtn.disabled).toBe(false);
    expect(pactSlot!.classList.contains('nc-pact-slot--disabled')).toBe(false);
    expect(pactSlot!.title).toBe('');
    expect(pactBtn.title).toContain('按 [P] 对');
    hud.destroy();
  });

  it('R24-06b (P2): boosts minimap explored-fog encounter diamond alpha >= 0.86 with inkDeep outline for Protanopia legibility', () => {
    const host = installDomStub();
    const run = createRun(3, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const targetIdx = vm.dungeon.cells.findIndex((c) => c.walkable);
    expect(targetIdx).toBeGreaterThanOrEqual(0);
    const foggedVm: UiViewModel = {
      ...vm,
      dungeon: {
        ...vm.dungeon,
        cells: vm.dungeon.cells.map((c, idx) =>
          idx === targetIdx ? { ...c, fog: 'explored' as const, marker: 'encounter' as const } : c,
        ),
      },
    };

    const hud = mountHud(host as unknown as HTMLElement);
    hud.update(foggedVm);
    const minimapCanvas = host.findByClass('nc-minimap-canvas')!;
    const minAlpha = Math.min(...minimapCanvas.canvasSpy.alphasAtRoomDraw);
    expect(minimapCanvas.canvasSpy.alphasAtRoomDraw.length).toBeGreaterThan(0);
    expect(minAlpha).toBeGreaterThanOrEqual(0.86);
    expect(minimapCanvas.canvasSpy.strokeStyles).toContain(PALETTE.inkDeep);
    hud.destroy();
  });
});
