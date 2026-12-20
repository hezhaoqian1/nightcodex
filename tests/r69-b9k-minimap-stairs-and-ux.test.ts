/**
 * Push #57 (R69-B9K) Main-Thread Regression Suite:
 * 1. Core [R162-Play-1]: Minimap unlocked exit stairs draws high-contrast PALETTE.jadeBright
 *    beacon halo + dark backing disc (distinct from amber vaults/hearths), omitted when stairsUnlocked=false.
 * 2. 16781 R147 Top #3: Party card ember status chip isolates `+N%` into `.nc-ember-pct-ext`
 *    while preserving verbatim textContent & aria-label/title.
 * 3. Core [R162-Play-2]:
 *    - Party slot button.title joins sections with `\n` (multi-line native hover tooltip);
 *    - Settlement `nextHook` enriches `距解锁新首发『...』还差 N 种<族系>入谱` with exact clan ratio `(当前 X/Y)`
 *      and wild-bound vs BaseCamp starter distinction, fail-closed on revoked Proxy / sparse codex entries.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE } from '../src/render/palette';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, SettlementView, UiViewModel } from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepoFile = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

type Listener = (ev: unknown) => void;

interface RecordedCanvasOp {
  readonly kind: 'fill' | 'stroke' | 'arc';
  readonly style: string;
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
  width = 0;
  height = 0;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly listeners = new Map<string, Set<Listener>>();
  readonly canvasOps: RecordedCanvasOp[] = [];
  private _ctx: unknown = null;

  readonly classList = {
    add: (...tokens: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) if (t) set.add(t);
      this.className = [...set].join(' ');
    },
    remove: (...tokens: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) set.delete(t);
      this.className = [...set].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      const next = force !== undefined ? force : !set.has(token);
      if (next) set.add(token);
      else set.delete(token);
      this.className = [...set].join(' ');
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
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
  }
  getContext(): CanvasRenderingContext2D {
    if (!this._ctx) {
      const ops = this.canvasOps;
      let fillStyle = '';
      let strokeStyle = '';
      let globalAlpha = 1;
      const stack: Array<{ f: string; s: string; a: number }> = [];
      this._ctx = {
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = v;
        },
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: string) {
          strokeStyle = v;
        },
        get globalAlpha() {
          return globalAlpha;
        },
        set globalAlpha(v: number) {
          globalAlpha = v;
        },
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        font: '12px sans-serif',
        textAlign: 'left',
        textBaseline: 'top',
        save() {
          stack.push({ f: fillStyle, s: strokeStyle, a: globalAlpha });
        },
        restore() {
          const s = stack.pop();
          if (s) {
            fillStyle = s.f;
            strokeStyle = s.s;
            globalAlpha = s.a;
          }
        },
        setTransform() {},
        scale() {},
        translate() {},
        rotate() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        arc() {
          ops.push({ kind: 'arc', style: strokeStyle || fillStyle });
        },
        ellipse() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        rect() {},
        clip() {},
        fill() {
          ops.push({ kind: 'fill', style: fillStyle });
        },
        stroke() {
          ops.push({ kind: 'stroke', style: strokeStyle });
        },
        fillText() {},
        strokeText() {},
        drawImage() {},
        setLineDash() {},
        measureText: (t: string) => ({ width: t.length * 8 }),
      };
    }
    return this._ctx as CanvasRenderingContext2D;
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
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  return { host };
}

describe('Push #57 (R69-B9K) Main-Thread: Minimap Unlocked Stairs Jade Beacon, Crowded Ember % Span, Multi-Line Party Title & Settlement Starter Progress', () => {
  it('[Core R162-Play-1] draws PALETTE.jadeBright beacon halo on unlocked exit stairs and omits it when stairsUnlocked=false', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const cellsWithExit = [
        {
          x: 1,
          y: 1,
          tile: 'floor' as const,
          walkable: true,
          hasLantern: true,
          fog: 'visible' as const,
          marker: 'none' as const,
        },
        {
          x: 2,
          y: 1,
          tile: 'floor' as const,
          walkable: true,
          hasLantern: false,
          fog: 'explored' as const,
          marker: 'exit' as const,
        },
      ];

      // 1. Unlocked stairs -> jadeBright beacon ring painted on minimap canvas
      const unlockedVm: UiViewModel = {
        ...baseExplore,
        phase: 'explore',
        battle: null,
        dungeon: {
          ...baseExplore.dungeon,
          width: 4,
          height: 3,
          playerX: 1,
          playerY: 1,
          stairsUnlocked: true,
          cells: cellsWithExit,
        },
      };
      hud.update(unlockedVm, { isPreview: false });
      const minimapCanvas = env.host.findByClass('nc-minimap-canvas')!;
      const jadeStrokesUnlocked = minimapCanvas.canvasOps.filter(
        (op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.jadeBright.toUpperCase(),
      );
      expect(jadeStrokesUnlocked.length).toBeGreaterThanOrEqual(1);

      // 2. Boss-locked stairs (stairsUnlocked: false) -> NO jadeBright beacon ring
      minimapCanvas.canvasOps.length = 0;
      const lockedVm: UiViewModel = {
        ...unlockedVm,
        dungeon: {
          ...unlockedVm.dungeon,
          stairsUnlocked: false,
        },
      };
      hud.update(lockedVm, { isPreview: false });
      const jadeStrokesLocked = minimapCanvas.canvasOps.filter(
        (op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.jadeBright.toUpperCase(),
      );
      expect(jadeStrokesLocked.length).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('[16781 R147 Top #3 & Core R162-Play-2] wraps ember +N% in .nc-ember-pct-ext with full textContent & uses multi-line \\n party slot titles', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const battleVm: UiViewModel = {
        ...baseBattle,
        party: baseBattle.party.map((u, idx) =>
          idx === 2
            ? {
                ...u,
                clan: 'ember',
                isActive: false,
                statuses: [
                  { id: 'corrode', shortLabel: '蚀', tone: 'corrode', stacks: 2, duration: 2 },
                  { id: 'ember', shortLabel: '烬', tone: 'ember', stacks: 2, duration: 3 },
                ],
                clanTelemetry: {
                  corrodeStacks: 2,
                  corrodeDefShred: 2,
                  corrodeEotDamage: 5,
                  sealStacks: 0,
                  sealSlow: 0,
                  echoStacks: 0,
                  pendingEcho: 0,
                  emberStacks: 2,
                  emberBonusPct: 27,
                },
                switchForecast: {
                  matchup: 'advantage',
                  counteredByEnemyElement: null,
                  countersEnemyElement: 'metal',
                  estimatedIncomingDamage: 12,
                  estimatedNetDamage: 12,
                  isForcedSwitch: false,
                  badgeLabel: '克·稳',
                  badgeTone: 'advantage',
                  lethalRisk: false,
                  highRisk: false,
                  tooltip: '火克金 · 换入预计承伤 12',
                },
                eotWarning: {
                  corrodeDamage: 5,
                  echoDamage: 0,
                  totalDamage: 5,
                  netHpDamage: 5,
                  lethalRisk: false,
                  badgeLabel: '末-5',
                  tooltip: '回合末侵蚀 -5 气血',
                },
              }
            : u,
        ),
      };

      hud.update(battleVm, { isPreview: false });

      // Multi-line party slot button title (separated by \n instead of single-line ' · ')
      const slotButtons = env.host.findAllByClass('nc-party-slot');
      const benchBtn = slotButtons[2]!;
      expect(benchBtn.title).toContain('\n');
      expect(benchBtn.title).toContain('火克金 · 换入预计承伤 12');
      expect(benchBtn.title).toContain('回合末侵蚀');

      // Ember status pill isolates '+27%' into .nc-ember-pct-ext while preserving verbatim full text '烬2+27%'
      const emberVmNoSwitch: UiViewModel = {
        ...battleVm,
        party: battleVm.party.map((u, idx) => (idx === 2 ? { ...u, switchForecast: undefined } : u)),
      };
      hud.update(emberVmNoSwitch, { isPreview: false });
      const emberExt = env.host.findByClass('nc-ember-pct-ext');
      expect(emberExt).not.toBeNull();
      expect(emberExt!.textContent).toBe('+27%');
      expect(emberExt!.parentElement!.fullText).toBe('烬2+27%');

      // Core [R163-Play-2]: When shield absorbs 100% of EOT DoT (netHpDamage === 0, !lethalRisk),
      // render neutral jade `盾抵5` (.nc-eot-badge--shielded) instead of misleading alarm `末-5`
      const shieldedEotVm: UiViewModel = {
        ...emberVmNoSwitch,
        party: emberVmNoSwitch.party.map((u, idx) =>
          idx === 2
            ? {
                ...u,
                shield: 6,
                eotWarning: {
                  corrodeDamage: 5,
                  echoDamage: 0,
                  totalDamage: 5,
                  netHpDamage: 0,
                  lethalRisk: false,
                  badgeLabel: '末-5',
                  tooltip: '回合末侵蚀余毒预计受创 5（2 层） · 护盾抵消 5，净损 0 气血',
                },
              }
            : u,
        ),
      };
      hud.update(shieldedEotVm, { isPreview: false });
      const eotBadge2 = env.host.findAllByClass('nc-party-slot')[2]!.findByClass('nc-eot-badge')!;
      expect(eotBadge2.hidden).toBe(false);
      expect(eotBadge2.textContent).toBe('盾抵5');
      expect(eotBadge2.classList.contains('nc-eot-badge--shielded')).toBe(true);
      expect(eotBadge2.classList.contains('nc-eot-badge--lethal')).toBe(false);
      expect(eotBadge2.title).toContain('净损 0 气血');
    } finally {
      hud.destroy();
    }
  });

  it('[Core R162-Play-2] settlement nextHook enriches starter unlock hint with clan ratio (当前 X/Y) & wild-vs-BaseCamp distinction and fails closed on hostile codex', () => {
    const env = installFakeDom();
    const overlay = mountSettlementOverlay(env.host as unknown as HTMLElement, {
      onRestartRun: () => {},
      onOpenCodex: () => {},
    });
    try {
      const baseCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
      const customCodex: CodexView = {
        ...baseCodex,
        boundSpeciesCount: 5,
        entries: [
          { ...baseCodex.entries[0]!, speciesId: 'corrode_a', name: '锈蚀兽', clan: 'corrode', boundCount: 1 },
          { ...baseCodex.entries[0]!, speciesId: 'corrode_b', name: '苔蚀兽', clan: 'corrode', boundCount: 1 },
          { ...baseCodex.entries[0]!, speciesId: 'corrode_c', name: '棘蚀兽', clan: 'corrode', boundCount: 0 },
          { ...baseCodex.entries[0]!, speciesId: 'ember_a', name: '烛烬兽', clan: 'ember', boundCount: 2 },
        ],
      };

      const settlement: SettlementView = {
        outcome: 'defeat',
        floorReached: 2,
        maxFloor: 5,
        turnsElapsed: 24,
        battlesWon: 5,
        pactsSucceeded: 2,
        pactsAttempted: 3,
        relicsCollected: 3,
        codexBoundCount: 5,
        previousCodexBoundCount: 3,
        codexTotalSpecies: 84,
        newlyBoundSpecies: ['锈蚀兽'],
        newlyBoundBeasts: [
          { speciesId: 'corrode_a', name: '锈蚀兽', clan: 'corrode', element: 'wood' },
        ],
        nextRunBonusPct: 0.6,
        nextRunBonusLabel: '+0.6%',
        runBonusDeltaLabel: '+0.2%',
        nextTargetHint: '距解锁新首发『锈蚀兽』还差 1 种蚀渊族入谱',
      };

      overlay.update(settlement, customCodex, false);
      const nextHook = env.host.findByClass('nc-settlement-next-hook')!;
      expect(nextHook.hidden).toBe(false);
      expect(nextHook.textContent).toContain('距解锁新首发『锈蚀兽』还差 1 种蚀渊族入谱');
      expect(nextHook.textContent).toContain('当前 2/3');
      expect(nextHook.textContent).toContain('已野外入谱');
      expect(nextHook.textContent).toContain('据点编为初始主战');

      // Non-starter hint remains strictly verbatim
      overlay.update(
        { ...settlement, nextTargetHint: '前往 3F 探寻尚未入谱的幽鸣族夜兽' },
        customCodex,
        false,
      );
      expect(nextHook.textContent).toBe('◎ 下一夜追寻建议：前往 3F 探寻尚未入谱的幽鸣族夜兽');

      // Hostile revoked Proxy codex entries fails closed without throwing
      const rev = Proxy.revocable({}, {});
      rev.revoke();
      const hostileCodex: CodexView = {
        ...customCodex,
        entries: rev.proxy as unknown as CodexView['entries'],
      };
      expect(() => overlay.update(settlement, hostileCodex, false)).not.toThrow();
    } finally {
      overlay.destroy();
    }
  });

  it('keeps hud.ts, settlementOverlay.ts, and this test free of forbidden terms and star glyphs', () => {
    for (const rel of [
      'src/ui/hud.ts',
      'src/ui/settlementOverlay.ts',
      'tests/r69-b9k-minimap-stairs-and-ux.test.ts',
    ]) {
      const src = readRepoFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src.includes('\u2605'), `Forbidden star glyph in ${rel}`).toBe(false);
    }
  });
});
