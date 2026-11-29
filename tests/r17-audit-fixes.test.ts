import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BattleEntranceDirector } from '../src/render/battleEntrance';
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import { createRun } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { UiViewModel, UnitSwitchForecastView } from '../src/ui/viewModel';

class StubEl {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubEl[] = [];
  public parentNode: StubEl | null = null;
  public focusCalls = 0;
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public appendChild(child: StubEl): StubEl {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public replaceChildren(...nodes: StubEl[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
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
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public closest(selector: string): StubEl | null {
    let cur: StubEl | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }
  public querySelectorAll(selector: string): StubEl[] {
    const out: StubEl[] = [];
    const walk = (el: StubEl): void => {
      if (selector === '[role="dialog"]' && el.getAttribute('role') === 'dialog') {
        out.push(el);
      }
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }
  public findAllByClass(cls: string): StubEl[] {
    const out: StubEl[] = [];
    const walk = (el: StubEl): void => {
      if (el.classList.contains(cls)) out.push(el);
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }
  public focus(): void {
    this.focusCalls += 1;
    const doc = (globalThis as { document?: { activeElement: unknown } }).document;
    if (doc) doc.activeElement = this;
  }
  public blur(): void {}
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
}

describe('R17 Read-Only Deep Commit Audit Fixes (3 P1 + 3 P2)', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

  function installDomStub(): { dispatchWindowKeyDown: (ev: { key: string; shiftKey?: boolean; preventDefault: () => void }) => void } {
    for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'Element', 'Node'] as const) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const keyListeners: Array<(ev: unknown) => void> = [];
    const body = new StubEl('body');
    const fakeDocument = {
      activeElement: body as unknown,
      body,
      createElement: (tag: string) => new StubEl(tag),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {} }),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (type === 'keydown') keyListeners.push(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (type === 'keydown') {
          const idx = keyListeners.indexOf(fn);
          if (idx >= 0) keyListeners.splice(idx, 1);
        }
      },
    };
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('HTMLElement', StubEl);
    setGlobal('HTMLButtonElement', StubEl);
    setGlobal('HTMLCanvasElement', StubEl);
    setGlobal('Element', StubEl);
    setGlobal('Node', StubEl);
    setGlobal('document', fakeDocument);
    setGlobal('window', fakeWindow);
    return {
      dispatchWindowKeyDown: (ev) => {
        for (const fn of [...keyListeners]) fn(ev);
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

  it('R17 P1-1: prevents 1-frame blackout flicker at exact wipe -> arrive boundary (340.0ms / 340.5ms) in reduced entrance mode', () => {
    const dir = new BattleEntranceDirector();
    dir.start({
      isBoss: false,
      reducedMotion: true,
      enemyWorldPos: { x: 8, y: 6 },
      playerWorldPos: { x: 7, y: 6 },
      enemyName: '松烬兽',
      seed: 3,
    });

    // Advance to exact wipe -> arrive boundary: 340.0ms
    dir.update(0.34);
    const at340 = dir.getSnapshot();
    expect(at340.phase).toBe('arrive');
    expect(at340.renderScene).toBe('battle');
    expect(at340.unitAlpha, 'unitAlpha must NEVER drop to 0 at 340.0ms in reduced mode').toBe(1);
    expect(at340.plateAlpha, 'plateAlpha must NEVER drop to 0 at 340.0ms in reduced mode').toBe(1);
    expect(at340.hudAlpha, 'hudAlpha must NEVER drop to 0 at 340.0ms in reduced mode').toBe(1);

    // Sub-millisecond after boundary: 340.5ms
    dir.update(0.0005);
    const at3405 = dir.getSnapshot();
    expect(at3405.unitAlpha).toBe(1);
    expect(at3405.plateAlpha).toBe(1);
    expect(at3405.hudAlpha).toBe(1);
  });

  it('R17 P1-2: visually distinguishes advantage + heavyDamageRisk (`highRisk: true`) as amber dotted `克·承压!` on HUD without breaking safe `克敌 ▲`', () => {
    installDomStub();
    const host = new StubEl('div');
    const run = createRun(3, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const baseVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });

    const safeAdv: UnitSwitchForecastView = {
      matchup: 'advantage',
      counteredByEnemyElement: null,
      countersEnemyElement: 'wood',
      estimatedIncomingDamage: 10,
      estimatedNetDamage: 10,
      highRisk: false,
      lethalRisk: false,
      isForcedSwitch: false,
      badgeLabel: '克敌 ▲',
      badgeTone: 'advantage',
      tooltip: '切入「苔蚀兽」：克制敌方木行 · 预计承伤 10',
    };
    const riskyAdv: UnitSwitchForecastView = {
      ...safeAdv,
      estimatedIncomingDamage: 48,
      estimatedNetDamage: 48,
      highRisk: true,
      tooltip: '切入「烛烬兽」：克制敌方木行 · 预计承伤 48（高承伤风险）',
    };

    const vm: UiViewModel = {
      ...baseVm,
      party: [
        baseVm.party[0]!,
        { ...baseVm.party[1]!, switchForecast: safeAdv },
        { ...baseVm.party[2]!, switchForecast: riskyAdv },
      ],
    };

    const hud = mountHud(host as unknown as HTMLElement, {});
    hud.update(vm);
    const badges = host.findAllByClass('nc-switch-badge');
    expect(badges.length).toBe(3);

    // Safe advantage keeps pure teal `克敌 ▲`
    expect(badges[1]!.textContent).toBe('克敌 ▲');
    expect(badges[1]!.classList.contains('nc-switch-badge--advantage')).toBe(true);
    expect(badges[1]!.classList.contains('nc-switch-badge--high-risk')).toBe(false);

    // High-risk advantage surfaces amber warning `克·承压!` with `--high-risk` dotted border modifier
    expect(badges[2]!.textContent).toBe('克·承压!');
    expect(badges[2]!.classList.contains('nc-switch-badge--advantage')).toBe(true);
    expect(badges[2]!.classList.contains('nc-switch-badge--high-risk')).toBe(true);
    hud.destroy();

    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-switch-badge--advantage\.nc-switch-badge--high-risk\s*\{[^}]*border-style:\s*dotted/);
  });

  it('R17 P1-3: enforces hard FIFO caps on pendingHitstops, hitFlashes, and unitMotions and eliminates inline setLineDash array literals in hot draw paths', () => {
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    for (let i = 0; i < 40; i += 1) {
      vfx.trigger(
        {
          id: `flood-${i}`,
          kind: 'hit',
          sourceId: `src_${i}`,
          targetId: `tgt_${i}`,
          value: 10,
          effectiveness: 'neutral',
          label: '10',
        },
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          delayMs: 50 + i * 5,
        },
      );
    }

    const internal = vfx as unknown as {
      pendingHitstops: unknown[];
      hitFlashes: unknown[];
      unitMotions: unknown[];
    };
    expect(internal.pendingHitstops.length).toBeLessThanOrEqual(16);
    expect(internal.hitFlashes.length).toBeLessThanOrEqual(16);
    expect(internal.unitMotions.length).toBeLessThanOrEqual(32);

    // Zero inline array literals passed to setLineDash / setLineDashSafe in hot Canvas2D renderers
    for (const rel of ['src/render/vfx.ts', 'src/render/creatures.ts', 'src/scenes/ExploreScene.ts']) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      expect(src, `${rel} should not allocate inline arrays in setLineDash([...])`).not.toMatch(
        /setLineDash(?:Safe)?\((?:ctx,\s*)?\[/,
      );
    }
  });

  it('R17 P2-1/P2-2/P2-3: tightens badge line-height to 1.25, caps 780p .nc-relic-list to 68px, and yields SettlementOverlay Tab trap when a stacked dialog is open even if activeElement is body', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-switch-badge\s*\{[^}]*line-height:\s*1\.25/);
    expect(css).toMatch(/\.nc-status-badge\s*\{[^}]*line-height:\s*1\.25/);
    const block780 = /@media\s*\(max-height:\s*780px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect(block780).toMatch(/\.nc-relic-list\s*\{[^}]*max-height:\s*68px/);

    const { dispatchWindowKeyDown } = installDomStub();
    const container = new StubEl('div');
    const overlay = mountSettlementOverlay(container as unknown as HTMLElement, {
      onRestartRun: () => {},
      onOpenCodex: () => {},
    });
    overlay.update(
      {
        outcome: 'victory',
        floorReached: 5,
        turnsElapsed: 20,
        newlyBoundSpecies: [],
        relicsCollected: 2,
      },
      { boundSpeciesCount: 3, totalSpecies: 48, entries: [] } as never,
      false,
    );
    const restartBtn = container.findAllByClass('nc-settlement-cta')[0]!;
    const callsAfterOpen = restartBtn.focusCalls;

    // Mount a sibling visible dialog (like CodexModal stacked above SettlementOverlay) and blur activeElement onto body
    const siblingBackdrop = new StubEl('div');
    const siblingDialog = new StubEl('div');
    siblingDialog.setAttribute('role', 'dialog');
    siblingBackdrop.appendChild(siblingDialog);
    container.appendChild(siblingBackdrop);
    (globalThis.document as unknown as { activeElement: unknown }).activeElement = globalThis.document.body;

    let prevented = false;
    dispatchWindowKeyDown({
      key: 'Tab',
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented, 'SettlementOverlay must yield Tab when a visible sibling dialog is open').toBe(false);
    expect(restartBtn.focusCalls).toBe(callsAfterOpen);
    overlay.destroy();
  });
});
