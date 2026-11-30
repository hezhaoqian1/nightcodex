import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun, step } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

class TrackedNode {
  public parentNode: TrackedNode | null = null;
  public readonly children: TrackedEl[] = [];

  public appendChild<T extends TrackedEl>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: TrackedEl): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: TrackedEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode && this instanceof TrackedEl) {
      this.parentNode.removeChild(this);
    }
  }
}

class TrackedEl extends TrackedNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
  public placeholder = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];

  private _className = '';
  private _textContent = '';
  public classNameWrites = 0;
  public textContentWrites = 0;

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
      const next = list.join(' ');
      if (next !== this._className) {
        this.className = next;
      }
      return want;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.classNameWrites += 1;
    this._className = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textContentWrites += 1;
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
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
  public closest(selector: string): TrackedEl | null {
    let cur: TrackedEl | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) return cur;
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      cur = cur.parentNode instanceof TrackedEl ? cur.parentNode : null;
    }
    return null;
  }
  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public getContext(): CanvasRenderingContext2D {
    return {
      save() {},
      restore() {},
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
      fill() {},
      stroke() {},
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
  public findAll(pred: (el: TrackedEl) => boolean): TrackedEl[] {
    const out: TrackedEl[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }
  public findByClass(cls: string): TrackedEl | null {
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

function extractRuleBlock(css: string, selectorRe: RegExp): string {
  return selectorRe.exec(css)?.[1] ?? '';
}

describe('R19 Strict Read-Only Audit Fixes (3 P1 + 2 P2)', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

  function installDomStub(): {
    host: TrackedEl;
    windowListeners: Array<{ type: string; fn: (ev: unknown) => void }>;
    flushRaf: () => void;
  } {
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
    const windowListeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
    const rafQueue: Array<() => void> = [];
    const body = new TrackedEl('body');
    const fakeDoc = {
      activeElement: null as unknown,
      body,
      createElement: (tag: string) => new TrackedEl(tag),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWin = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        windowListeners.push({ type, fn });
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        const idx = windowListeners.findIndex((l) => l.type === type && l.fn === fn);
        if (idx >= 0) windowListeners.splice(idx, 1);
      },
      requestAnimationFrame: (cb: () => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => {},
    };
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('Node', TrackedNode);
    setGlobal('Element', TrackedEl);
    setGlobal('HTMLElement', TrackedEl);
    setGlobal('HTMLButtonElement', TrackedEl);
    setGlobal('HTMLCanvasElement', TrackedEl);
    setGlobal('document', fakeDoc);
    setGlobal('window', fakeWin);
    return {
      host: new TrackedEl('div'),
      windowListeners,
      flushRaf: () => {
        while (rafQueue.length > 0) {
          const cb = rafQueue.shift();
          cb?.();
        }
      },
    };
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, desc);
    }
    savedGlobals.clear();
  });

  function makeLiveTwoFoeBattleVm(): UiViewModel {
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
    const base = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    if (!base.battle) throw new Error('Expected battle state');
    const foe0 = base.battle.foes[0]!;
    const foe1 =
      base.battle.foes[1] ?? {
        ...foe0,
        instanceId: 'foe_back_r19',
        name: '裂碑铁卫',
        row: 'back' as const,
      };
    return {
      ...base,
      battle: {
        ...base.battle,
        foes: [foe0, foe1],
        selectedTargetName: foe1.name,
        selectedTargetRow: 'back',
      },
    };
  }

  it('R19 F1 (P1): prevents 720p .nc-skill-popover--has-impact from wrapping head/status/impact and slicing blocked skill descriptions below 1 line', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);

    // Must keep <= 110px clearance cap AND lock head/status/impact strictly to 1 line each so >= 36px remains for 2 clean description lines
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-head\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-status\s*\{[^}]*white-space:\s*nowrap/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-popover-impact\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-impact-effect\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-desc\s*\{[^}]*line-height:\s*1\.2[5-8]/);

    const { host } = installDomStub();
    const vm = makeLiveTwoFoeBattleVm();
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    hud.update(vm);

    // Inspect blocked [L] skill (ember_pyre requires 3 stacks) and verify full impact + status tooltips are populated
    const battleActions = host.findByClass('nc-battle-actions')!;
    const blockedSlot = host.findAll((el) => el.classList.contains('nc-skill-slot--disabled'))[0];
    expect(blockedSlot).toBeDefined();
    battleActions.dispatch('mouseover', { target: blockedSlot });

    const impactEffect = host.findByClass('nc-skill-impact-effect')!;
    const popStatus = host.findByClass('nc-skill-pop-status')!;
    expect(impactEffect.title.length).toBeGreaterThan(0);
    expect(impactEffect.title).toBe(impactEffect.textContent);
    expect(popStatus.title).toBe(popStatus.textContent);
    hud.destroy();
  });

  it('R19 F2 (P1): eliminates 6-button battle action bar overflow on 3-skill species at 1280x720 via dense class + wider binding bar and fixes back-row damage tooltip', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const bindingBarBlock = extractRuleBlock(css, /\.nc-binding-bar\s*\{([^}]*)\}/);
    const barW = /width:\s*min\((\d+)px/.exec(bindingBarBlock)?.[1];
    expect(Number.parseInt(barW ?? '0', 10)).toBeGreaterThanOrEqual(776);

    const denseBlock = extractRuleBlock(css, /\.nc-battle-actions--dense\s*\{([^}]*)\}/);
    expect(denseBlock).toMatch(/gap:\s*[23]px/);
    const denseBtnBlock = extractRuleBlock(
      css,
      /\.nc-battle-actions--dense\s+\.nc-battle-action-btn\s*\{([^}]*)\}/,
    );
    expect(denseBtnBlock).toMatch(/padding:\s*3px\s+[34]px/);

    const { host } = installDomStub();
    const vm = makeLiveTwoFoeBattleVm();
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    hud.update(vm);

    const actions = host.findByClass('nc-battle-actions')!;
    expect(actions.classList.contains('nc-battle-actions--dense')).toBe(true);

    const targetBtn = host.findByClass('nc-battle-action-btn--target')!;
    expect(targetBtn.title).toContain('单攻受 60%');
    expect(targetBtn.title).toContain('群攻受 85%');
    expect(targetBtn.title).toContain('越排技受 100%');
    hud.destroy();
  });

  it('R19 F3 (P1): provides zero-thrash HudController.setBattleHudAlpha() fast-path without rewriting unrelated topbar/party/relic DOM nodes', () => {
    const { host } = installDomStub();
    const vm = makeLiveTwoFoeBattleVm();
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });

    // Initial full sync at alpha = 0 (hidden during wipe)
    hud.update(vm, { battleHudAlpha: 0 });
    expect(typeof hud.setBattleHudAlpha).toBe('function');

    const bindingBar = host.findByClass('nc-binding-bar')!;
    expect(bindingBar.hidden).toBe(true);

    const partySlots = host.findAll((el) => el.classList.contains('nc-party-slot'));
    const topbarNodes = host.findAll((el) => el.classList.contains('nc-top-chip'));
    expect(partySlots.length).toBeGreaterThan(0);

    const snapshotWrites = () => {
      const nodes = [...partySlots, ...topbarNodes];
      let sum = 0;
      for (const n of nodes) {
        sum += n.textContentWrites + n.classNameWrites;
        for (const c of n.findAll(() => true)) {
          sum += c.textContentWrites + c.classNameWrites;
        }
      }
      return sum;
    };

    const writesBefore = snapshotWrites();

    // Animate 10 consecutive arrive fade frames purely via setBattleHudAlpha
    for (let stepIdx = 1; stepIdx <= 9; stepIdx += 1) {
      hud.setBattleHudAlpha!(stepIdx * 0.1);
      expect(bindingBar.hidden).toBe(false);
      expect(bindingBar.style.opacity).toBe((stepIdx * 0.1).toFixed(3));
      expect(bindingBar.style.pointerEvents).toBe('none');
    }
    // Complete fade at alpha = 1
    hud.setBattleHudAlpha!(1);
    expect(bindingBar.hidden).toBe(false);
    expect(bindingBar.style.opacity).toBe('');
    expect(bindingBar.style.pointerEvents).toBe('');

    expect(snapshotWrites(), 'setBattleHudAlpha must not mutate topbar or party DOM nodes').toBe(
      writesBefore,
    );
    hud.destroy();
  });

  it('R19 F4 (P2): eliminates all inline tracePolygon(ctx, [...]) heap allocations in creatures.ts and uses setBattleHudAlpha fast-path in ExploreScene.ts', () => {
    const creaturesSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/render/creatures.ts'),
      'utf8',
    );
    expect(
      creaturesSrc,
      'creatures.ts must not allocate inline polygon arrays in tracePolygon(ctx, [...])',
    ).not.toMatch(/tracePolygon\s*\(\s*ctx\s*,\s*\[/);

    const exploreSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(exploreSrc).toContain('setBattleHudAlpha');
  });

  it('R19 F5 (P2): matches non-overlapping .nc-codex-scroll-cue panel color to --nc-bg-panel and gates cue dynamically via --has-more-below', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).not.toMatch(/\.nc-codex-detail-pane::after\b/);
    const cueBlock = extractRuleBlock(css, /\.nc-codex-scroll-cue\s*\{([^}]*)\}/);
    expect(cueBlock).toMatch(/background:\s*var\(--nc-bg-panel\)/);
    expect(cueBlock).toMatch(/height:\s*24px/);

    const { host, windowListeners, flushRaf } = installDomStub();
    const codexSnap = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const modal = mountCodexModal(host as unknown as HTMLElement);
    modal.open(codexSnap);

    const detailPane = host.findByClass('nc-codex-detail-pane')!;
    const scrollCue = host.findByClass('nc-codex-scroll-cue')!;
    // Short / non-overflowing pane (scrollHeight === clientHeight): cue MUST stay hidden
    detailPane.clientHeight = 520;
    detailPane.scrollHeight = 420;
    detailPane.scrollTop = 0;
    flushRaf();
    detailPane.dispatch('scroll');
    flushRaf();
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);
    expect(scrollCue.hidden).toBe(true);

    // Tall overflowing pane at scrollTop = 0: cue activates
    detailPane.scrollHeight = 860;
    detailPane.scrollTop = 0;
    detailPane.dispatch('scroll');
    flushRaf();
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);
    expect(scrollCue.hidden).toBe(false);

    // Scrolled to bottom: cue hides cleanly
    detailPane.scrollTop = 340;
    detailPane.dispatch('scroll');
    flushRaf();
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);
    expect(scrollCue.hidden).toBe(true);

    modal.destroy();
    expect(windowListeners.filter((l) => l.type === 'resize')).toHaveLength(0);
  });
});
