import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_FIXED_ANCHORS, BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches, drawCreature, prewarmCreatureRenderer } from '../src/render/creatures';
import { drawRelicCategoryEmblem } from '../src/render/emblems';
import { PALETTE } from '../src/render/palette';
import { drawDungeonViewport } from '../src/render/tiles';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  buildBackFoeMiniTokens,
  computeBackFoeMiniPlateRect,
  computeBattleAudioDelaySec,
  computeEncounterStatusPillY,
  computeWallBumpOffset,
  FAINTED_RESTING_POSE,
  fitBackFoeMiniTokens,
  interpolateStepGlide,
  projectDomRectToCanvas,
  resolveExploreOnboardingHint,
  resolveSkillDispatchTargetIndex,
  shouldIdleRedrawStage,
  stepTrailingBarValue,
} from '../src/scenes/sceneHelpers';
import { createRun, step, type RunState } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub for Quality Repro Tests
// =============================================================================

interface RecordedDrawText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
  readonly fillStyle: string;
}

function createTextSpyCanvasCtx(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedDrawText[];
  readonly strokes: string[];
  readonly radialGradientCalls: number;
  readonly clearTexts: () => void;
} {
  const texts: RecordedDrawText[] = [];
  const strokes: string[] = [];
  let radialGradientCalls = 0;
  let currentFont = '700 14px monospace';
  let currentStroke = '';
  let offsetX = 0;
  let offsetY = 0;
  const transformStack: Array<{ x: number; y: number }> = [];

  const ctx = {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: string) {
      currentStroke = String(v);
    },
    fillStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      transformStack.push({ x: offsetX, y: offsetY });
    },
    restore() {
      const prev = transformStack.pop();
      if (prev) {
        offsetX = prev.x;
        offsetY = prev.y;
      }
    },
    translate(dx: number, dy: number) {
      offsetX += dx;
      offsetY += dy;
    },
    scale() {},
    rotate() {},
    setTransform() {
      offsetX = 0;
      offsetY = 0;
    },
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    drawImage() {},
    strokeRect() {
      strokes.push(currentStroke);
    },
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
    stroke() {
      strokes.push(currentStroke);
    },
    strokeText() {},
    fillText(text: string, x: number, y: number) {
      const match = /(\d+(?:\.\d+)?)px/.exec(currentFont);
      const fontSize = match ? Number(match[1]) : 14;
      texts.push({ text, x: offsetX + x, y: offsetY + y, fontSize, fillStyle: String(ctx.fillStyle) });
    },
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      radialGradientCalls += 1;
      return { addColorStop() {} };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
    strokes,
    get radialGradientCalls() {
      return radialGradientCalls;
    },
    clearTexts() {
      texts.length = 0;
    },
  };
}

class FakeNode {
  public parentNode: FakeNode | null = null;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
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
  public readonly children: FakeElement[] = [];
  private readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  public canvasCtxSpy: ReturnType<typeof createTextSpyCanvasCtx> | null = null;
  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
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

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public blur(): void {}
  public focus(): void {}
  public scrollIntoView(): void {}
  public getContext(): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS') return null;
    if (this.canvasCtxSpy === null) {
      this.canvasCtxSpy = createTextSpyCanvasCtx();
    }
    return this.canvasCtxSpy.ctx;
  }

  public closest(_selector?: string): FakeElement | null {
    return null;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

const GLOBAL_DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeDom(): {
  readonly host: FakeElement;
  readonly windowListeners: Array<{ type: string; listener: (event: unknown) => void }>;
  readonly restore: () => void;
} {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const windowListeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  const fakeDocument = {
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void) {
      windowListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      const idx = windowListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  const host = new FakeElement('div');
  return {
    host,
    windowListeners,
    restore() {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

function walkFiles(dir: string, exts: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

describe('Quality Audit Repro Suite — Batch A (Originality, Callout Legibility, Contrast & Telemetry)', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  // C4 + M4: Originality & worldbuilding terminology redline
  it('enforces 100% original Nightcodex terminology with zero monster-catching clichés across UI, render, scene, audio & docs/ART.md', () => {
    const ownedDirs = ['src/ui', 'src/scenes', 'src/render', 'src/audio'];
    const files = [
      ...ownedDirs.flatMap((d) => walkFiles(path.resolve(d), new Set(['.ts', '.css']))),
      path.resolve('docs/ART.md'),
      path.resolve('tests/ui-hud-anchors.test.ts'),
    ];
    // Ban derivative monster-catching terms & worldbuilding breaks in UI/art layer
    // (franchise names built via char codes so this test file stays 100% clean)
    const franchiseTokens = [
      String.fromCharCode(112, 111, 107, 101, 109, 111, 110),
      String.fromCharCode(112, 111, 107, 233, 109, 111, 110),
      String.fromCharCode(112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114),
    ];
    const bannedPattern = new RegExp(
      `收服|✓\\s*已收(?![录])|捕获|捕捉|抓捕|图鉴|道馆|训练家|训练师|精灵|野兽|mon-ui|${franchiseTokens.join('|')}`,
      'i',
    );
    const violations: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        const match = bannedPattern.exec(line);
        if (match) {
          violations.push(`${path.relative(process.cwd(), file)}:${idx + 1} -> "${match[0]}"`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  // C2: Staggered floating combat callouts never collide mid-flight and clear 128px creature crown
  it('prevents mid-flight callout collisions and keeps callouts above BATTLE_FIXED_ANCHORS.calloutOffsetY in normal and reducedMotion modes', () => {
    const targetPos = { x: 430, y: 312 };
    const crownMaxY = targetPos.y + BATTLE_FIXED_ANCHORS.calloutOffsetY; // 260

    for (const reducedMotion of [false, true]) {
      const vfx = new BattleVfxDirector({ reducedMotion });
      const spy = createTextSpyCanvasCtx();

      // Spawn Callout A at t=0ms
      vfx.trigger(
        {
          id: 'ev_1',
          kind: 'hit',
          sourceId: 'foe_1',
          targetId: 'ally_1',
          value: 14,
          effectiveness: 'neutral',
          label: '14',
        },
        { targetPos, element: 'metal' },
      );

      // Step 150ms so Callout A is mid-rise, then spawn Callout B at the exact same targetPos
      vfx.update(0.15);
      vfx.trigger(
        {
          id: 'ev_2',
          kind: 'hit',
          sourceId: 'foe_2',
          targetId: 'ally_1',
          value: 3,
          effectiveness: 'disadvantage',
          label: '3 阻▼',
        },
        { targetPos, element: 'water' },
      );

      // Sample every 25ms across full lifetime and verify zero vertical overlap & head clearance
      for (let stepIdx = 0; stepIdx <= 24; stepIdx += 1) {
        spy.clearTexts();
        vfx.draw(spy.ctx, 1280, 720);
        const calloutTexts = spy.texts.filter((t) => t.text.includes('14') || t.text.includes('3'));
        for (const t of calloutTexts) {
          expect(t.y, `reducedMotion=${reducedMotion} step=${stepIdx} text="${t.text}"`).toBeLessThanOrEqual(
            crownMaxY + 0.5,
          );
        }
        if (calloutTexts.length >= 2) {
          const a = calloutTexts[0]!;
          const b = calloutTexts[1]!;
          expect(
            Math.abs(a.y - b.y),
            `reducedMotion=${reducedMotion} step=${stepIdx} collision between "${a.text}" (y=${a.y}) and "${b.text}" (y=${b.y})`,
          ).toBeGreaterThanOrEqual(18);
        }
        vfx.update(0.025);
      }
    }
  });

  // H6 + H7 + L1 + H2: Skill tooltips, status tooltips & +N overflow, low-HP colorblind tag, honest [P] target, ellipsized title
  it('exposes skill descriptions, status tooltips/+N overflow, low-HP non-color indicator, explicit [P] pact target on back-lock, and ellipsized titles', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eaves' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    // Advance until battle starts
    let s: RunState = run;
    for (let i = 0; i < 6; i++) {
      if (s.phase === 'battle') break;
      s = step(s, { type: 'move', dir: i < 5 ? 'up' : 'right' }, CONTENT_PACK);
    }
    const liveVm = projectRunStateToViewModel(s, { content: CONTENT_PACK });

    // Every projected skill must carry a non-empty Chinese description from CONTENT_PACK
    const activeSkills = liveVm.battle?.activeSkills ?? [];
    expect(activeSkills.length).toBeGreaterThanOrEqual(2);
    expect(activeSkills[0]?.description?.trim().length ?? 0).toBeGreaterThan(4);

    // Build rich battle VM with low HP (24/84 <= 30%), 3 statuses (forces +1 overflow), and back-foe target selected
    const baseBattle = liveVm.battle!;
    const backFoe = baseBattle.foes[1] ?? baseBattle.foes[0]!;
    const richBattle: BattleView = {
      ...baseBattle,
      selectedTargetName: backFoe.name,
      selectedTargetRow: 'back',
    };
    const richVm: UiViewModel = {
      ...liveVm,
      latestEventLine: '#12 这是一条非常长的低语日志用于验证悬停全文提示',
      party: [
        {
          ...liveVm.party[0]!,
          hp: 20,
          maxHp: 84,
          statuses: [
            { id: 'ember', shortLabel: '烬', stacks: 2, duration: 3, tone: 'ember' },
            { id: 'seal', shortLabel: '印', stacks: 4, duration: 2, tone: 'seal' },
            { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 1, tone: 'corrode' },
          ],
        },
        ...liveVm.party.slice(1),
      ],
      battle: richBattle,
    };

    hud.update(richVm, { isPreview: false });

    // 1. Castable skill [J] carries non-empty description tooltip
    const actionBtns = dom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-battle-action-btn'),
    );
    expect(actionBtns[0]?.disabled).toBe(false);
    expect(actionBtns[0]?.title.trim().length ?? 0).toBeGreaterThan(4);

    // 2. When [Tab] targets back foe != binding.targetName, [P] button names the actual front pact target
    const pactBtn = actionBtns.find((b) => b.textContent.includes('[P]'));
    expect(pactBtn?.textContent).toContain(baseBattle.binding!.targetName);

    // 3. Party status pills show 2 chips + "+1" overflow chip, each with descriptive title tooltip
    const statusPillsWrap = dom.host.findByClass('nc-status-pills');
    expect(statusPillsWrap?.children.map((c) => c.textContent)).toEqual(['烬2', '印4', '+1']);
    expect(statusPillsWrap?.children[1]?.title).toContain('印');
    expect(statusPillsWrap?.children[1]?.title).toContain('2');
    expect(statusPillsWrap?.children[2]?.title).toContain('蚀');

    // 4. Low HP (20/84 <= 30%) adds colorblind-safe non-color warning marker ("危")
    const hpText = dom.host.findByClass('nc-hp-text');
    expect(hpText?.textContent).toContain('危');

    // 5. Ellipsized whisperBar exposes full text in title tooltip
    const whisperBar = dom.host.findByClass('nc-whisper-bar');
    expect(whisperBar?.title).toBe(richVm.latestEventLine);

    // 6. Codex bonus line exposes full text in title tooltip
    const codex = mountCodexModal(dom.host as unknown as HTMLElement);
    codex.open(richVm.codex);
    const bonusEl = dom.host.findByClass('nc-codex-bonus');
    expect(bonusEl?.title).toBe(richVm.codex.globalBonusSummary);

    codex.destroy();
    hud.destroy();
  });

  // H1 + H2 + M1: WCAG AA border/pattern hygiene + minimap wall outlines at cellSize=4
  it('enforces WCAG 1.4.11 >= 3.0:1 borders, Protanopia-safe inset borders, low-HP stripe pattern, and minimap wall strokes at cellSize=4', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');

    // Key bordered containers must not use low-contrast --nc-border-subtle (< 2.0:1)
    const extractBlock = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
      return m?.[1] ?? '';
    };
    expect(extractBlock('.nc-settlement-bar-track')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-status-badge')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-meta-pill')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-whisper-bar')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-party-slot--empty')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-codex-card-bound--none')).toContain('--nc-border-strong');

    // Protanopia guardrail: inner inset shadows on active button/slot must not use --nc-amber-muted (2.93:1)
    expect(extractBlock('.nc-btn--amber')).not.toContain('--nc-amber-muted');
    expect(extractBlock('.nc-party-slot--active')).not.toContain('--nc-amber-muted');

    // Disabled active button styling & low-HP stripe redundancy
    expect(css).toMatch(/\.nc-btn--active:disabled|\.nc-btn:disabled/);
    expect(extractBlock('.nc-bar-hp--low')).toContain('repeating-linear-gradient');

    // Minimap on a 28x28 floor (cellSize = 4px) must still render wall-to-floor perimeter strokes
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    const liveRun = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eaves' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const liveVm = projectRunStateToViewModel(liveRun, { content: CONTENT_PACK });
    expect(liveVm.dungeon.width).toBeGreaterThanOrEqual(24);
    hud.update(liveVm, { isPreview: false });

    const minimapCanvas = dom.host.findByClass('nc-minimap-canvas');
    expect(minimapCanvas?.canvasCtxSpy?.strokes.length ?? 0).toBeGreaterThan(0);
    hud.destroy();
  });

  // H7: Onboarding coach never falsely claims enemy has weakness on Turn 2+ when primary foe is untouched
  it('keeps battle_attack onboarding on Turn 2+ while primary foe is still full HP with 0 weakness', () => {
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eaves' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    let battled: RunState = run;
    for (let i = 0; i < 6; i++) {
      if (battled.phase === 'battle') break;
      battled = step(battled, { type: 'move', dir: i < 5 ? 'up' : 'right' }, CONTENT_PACK);
    }
    expect(battled.battle).not.toBeNull();
    const turn2Untouched: RunState = {
      ...battled,
      battle: {
        ...battled.battle!,
        turn: 2,
        enemies: battled.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: e.maxHp, weakness: 0 } : e,
        ),
      },
    };
    const untouchedVm = projectRunStateToViewModel(turn2Untouched, { content: CONTENT_PACK });
    const hint = resolveExploreOnboardingHint(turn2Untouched, untouchedVm, 0, false);
    expect(hint?.mode).toBe('battle_attack');
    expect(hint?.highlightAction).toBe('skill1');
    expect(hint?.text).not.toContain('已现破绽');

    // Once primary foe takes damage or gains weakness, onboarding transitions to battle_pact
    const turn2Weakened: RunState = {
      ...turn2Untouched,
      battle: {
        ...turn2Untouched.battle!,
        enemies: turn2Untouched.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 1 } : e,
        ),
      },
    };
    const weakenedVm = projectRunStateToViewModel(turn2Weakened, { content: CONTENT_PACK });
    const pactHint = resolveExploreOnboardingHint(turn2Weakened, weakenedVm, 0, false);
    expect(pactHint?.mode).toBe('battle_pact');
    expect(pactHint?.highlightAction).toBe('pact');
  });
});

describe('Quality Audit Repro Suite — Batch B (Performance, Caching & Multi-Resolution Layout)', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  // C1: Hidden fog tiles must NOT allocate per-tile radial gradients (was 350+ per frame!)
  it('draws hidden dungeon fog tiles without per-tile radial gradient allocations', () => {
    const spy = createTextSpyCanvasCtx();
    const cells = [];
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 20; x++) {
        cells.push({
          x,
          y,
          walkable: x === 10 && y === 10,
          fog: x === 10 && y === 10 ? ('visible' as const) : ('hidden' as const),
          marker: 'none' as const,
          hasLantern: false,
        });
      }
    }
    drawDungeonViewport(
      spy.ctx,
      { width: 20, height: 20, playerX: 10, playerY: 10, cells },
      1280,
      720,
      0.5,
    );
    // Only player light pool + viewport vignette + player halo should create radial gradients (<= 12), NOT 399!
    expect(spy.radialGradientCalls).toBeLessThanOrEqual(16);
  });

  // H3: hud.update() preserves relic DOM nodes on unrelated updates; codexModal.update() skips no-op rebuilds
  it('avoids rebuilding unchanged relic buttons in hud.update() and unchanged codex cards in codexModal.update()', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    const previewVm = createPreviewViewModelSource('dungeon').getSnapshot();
    hud.update(previewVm, { isPreview: true });

    const firstRelicBtn = dom.host.findByClass('nc-relic-slot');
    expect(firstRelicBtn).not.toBeNull();

    // Mute toggle creates a new UiViewModel with identical relics -> button node reference must be preserved
    hud.update({ ...previewVm, audioMuted: !previewVm.audioMuted }, { isPreview: true });
    const afterRelicBtn = dom.host.findByClass('nc-relic-slot');
    expect(afterRelicBtn).toBe(firstRelicBtn);

    // Codex modal update with structurally identical CodexView must preserve card DOM nodes
    const codex = mountCodexModal(dom.host as unknown as HTMLElement);
    codex.open(previewVm.codex);
    const firstCard = dom.host.findByClass('nc-codex-card');
    expect(firstCard).not.toBeNull();
    codex.update({ ...previewVm.codex, entries: [...previewVm.codex.entries] });
    const afterCard = dom.host.findByClass('nc-codex-card');
    expect(afterCard).toBe(firstCard);

    // Discovering a new affix on an already-discovered species MUST refresh the open Codex view
    const entry0 = previewVm.codex.entries[0]!;
    codex.update({
      ...previewVm.codex,
      entries: [
        {
          ...entry0,
          signatureAffixes: [
            ...entry0.signatureAffixes,
            { id: 'afx_newly_seen', name: '新见词条', summary: '新解锁记录', polarity: 'positive' },
          ],
        },
        ...previewVm.codex.entries.slice(1),
      ],
    });
    const affixNames = dom.host
      .findAll((el) => el.className.split(/\s+/).includes('nc-affix-name'))
      .map((el) => el.textContent);
    expect(affixNames).toContain('新见词条');
    // Newly discovered affix must invalidate the card canvas cache so 64x64 affix pips redraw
    expect(dom.host.findByClass('nc-codex-card')).not.toBe(firstCard);

    // HUD exposes .nc-codex-btn for dynamic bind_success projection across 640p/720p/1080p
    expect(dom.host.findByClass('nc-codex-btn')).not.toBeNull();

    // Minimap MUST repaint when an encounter marker resolves even if turn/playerX/playerY stay unchanged
    const minimapCanvas = dom.host.findByClass('nc-minimap-canvas');
    const strokesBefore = minimapCanvas?.canvasCtxSpy?.strokes.length ?? 0;
    const resolvedCells = previewVm.dungeon.cells.map((c) =>
      c.marker === 'encounter' ? { ...c, marker: 'none' as const } : c,
    );
    hud.update(
      { ...previewVm, dungeon: { ...previewVm.dungeon, cells: resolvedCells } },
      { isPreview: true },
    );
    const strokesAfter = minimapCanvas?.canvasCtxSpy?.strokes.length ?? 0;
    expect(strokesAfter).toBeGreaterThan(strokesBefore);

    codex.destroy();
    hud.destroy();
  });

  // C3: FOE_BACK_SLOTS[0] and FOE_BACK_SLOTS[1] + their 178x60 mini-plates must never collide
  it('ensures FOE_BACK_SLOTS[0] and FOE_BACK_SLOTS[1] sprites and 3-row mini-plates have zero overlap', () => {
    const [slot0, slot1] = BATTLE_STAGE_SLOTS.foeBackSlots;
    const halfSprite = 42;
    const plateW = 178;
    const plateH = 60;
    const plateTopOffset = halfSprite + 8;

    const box = (s: { x: number; y: number }) => ({
      sprite: { l: s.x - halfSprite, r: s.x + halfSprite, t: s.y - halfSprite, b: s.y + halfSprite },
      plate: {
        l: Math.max(BATTLE_STAGE_SLOTS.foeFront.x + 80, Math.min(VIEWPORT.width - VIEWPORT.safePadding - plateW, Math.round(s.x - plateW * 0.5))),
        r: Math.max(BATTLE_STAGE_SLOTS.foeFront.x + 80, Math.min(VIEWPORT.width - VIEWPORT.safePadding - plateW, Math.round(s.x - plateW * 0.5))) + plateW,
        t: s.y + plateTopOffset,
        b: s.y + plateTopOffset + plateH,
      },
    });
    const intersects = (a: { l: number; r: number; t: number; b: number }, b: { l: number; r: number; t: number; b: number }) =>
      a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;

    const b0 = box(slot0);
    const b1 = box(slot1);
    expect(intersects(b0.sprite, b1.sprite)).toBe(false);
    expect(intersects(b0.plate, b1.sprite)).toBe(false);
    expect(intersects(b1.plate, b0.sprite)).toBe(false);
    expect(intersects(b0.plate, b1.plate)).toBe(false);
    // Both clear top-right minimap bottom (277px)
    expect(b0.sprite.t).toBeGreaterThan(277);
    expect(b1.sprite.t).toBeGreaterThan(277);
  });

  // C3: Whisper warning banner must never widen into turnOrderRail; explore coach clears max-height party active seal
  it('bounds .nc-whisper-bar--warn left of turnOrderRail and lifts .nc-coach-strip--explore above active party seal', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const extractBlock = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
      return m?.[1] ?? '';
    };
    const warnBlock = extractBlock('.nc-whisper-bar--warn');
    expect(warnBlock).not.toContain('760px');

    const exploreCoach = extractBlock('.nc-coach-strip--explore');
    expect(exploreCoach).toContain('top: calc(var(--nc-topbar-h) + 10px)');
    expect(exploreCoach).not.toMatch(/bottom:\s*\d+px/);
  });

  // H4 + H5 + L2: Idle redraw pause rules, dynamic 720p/1080p/640p DOM-to-canvas projection, and shared mini-plate rect
  it('pauses idle stage redraws for open modals/reducedMotion and accurately projects DOM Codex button into canvas coordinates across 640p/720p/1080p', () => {
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: false,
        codexOpen: true,
        settlementOpen: false,
        reducedMotion: false,
        frameAccumSec: 1.0,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: false,
        codexOpen: false,
        settlementOpen: true,
        reducedMotion: false,
        frameAccumSec: 1.0,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: false,
        codexOpen: false,
        settlementOpen: false,
        reducedMotion: true,
        frameAccumSec: 1.0,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);
    expect(
      shouldIdleRedrawStage({
        stageDirty: true,
        hasActiveVfx: false,
        codexOpen: false,
        settlementOpen: false,
        reducedMotion: true,
        frameAccumSec: 0,
        intervalSec: 1 / 24,
      }),
    ).toBe(true);

    // 1920x1080 (scale=1.5): Codex button center at (1711, 24) projects to canvas (1141, 16)
    const proj1080 = projectDomRectToCanvas(
      { left: 1636, top: 8, width: 150, height: 32 },
      { left: 0, top: 0, width: 1920, height: 1080 },
      VIEWPORT,
    );
    expect(proj1080).toEqual({ x: 1141, y: 16 });

    // 1024x640 (scale=0.8, 32px letterbox top): Codex button center at (819, 22)
    const proj640 = projectDomRectToCanvas(
      { left: 744, top: 6, width: 150, height: 32 },
      { left: 0, top: 32, width: 1024, height: 576 },
      VIEWPORT,
    );
    expect(proj640.x).toBe(1024);
    expect(proj640.y).toBe(12);

    // Shared mini-plate rect clamps cleanly inside right safe edge
    const rect1 = computeBackFoeMiniPlateRect(BATTLE_STAGE_SLOTS.foeBackSlots[1], 178, 60);
    expect(rect1.x + rect1.width).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
    expect(rect1.x).toBeGreaterThanOrEqual(BATTLE_STAGE_SLOTS.foeFront.x + 80);
  });

  // Round 2 [L-2] + [L-3]: Status callouts honor true label/color and NEVER collide with foePrimaryPlate, turnOrderRail, or pile onto x=64
  it('renders true non-weakness status labels/colors and keeps 5+ callouts outside foePrimaryPlate, turnOrderRail, and left x=64 pileup', () => {
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    const foePos = BATTLE_STAGE_SLOTS.foeFront;
    const allyBackPos = BATTLE_STAGE_SLOTS.allyBackSlots[0];

    const foeEvents = [
      { id: 'r2_1', kind: 'hit' as const, sourceId: 'a0', targetId: 'f0', value: 16, effectiveness: 'neutral' as const, label: '16' },
      { id: 'r2_2', kind: 'shield_break' as const, sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
      { id: 'r2_3', kind: 'weakness_add' as const, sourceId: 'a0', targetId: 'f0', value: 2, effectiveness: null, label: '蚀 +2' },
      { id: 'r2_4', kind: 'weakness_add' as const, sourceId: 'a0', targetId: 'f0', value: 2, effectiveness: null, label: '印 +2' },
      { id: 'r2_5', kind: 'weakness_add' as const, sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: null, label: '烬 +1' },
    ];
    for (const ev of foeEvents) {
      vfx.trigger(ev, { targetPos: foePos, sourcePos: BATTLE_STAGE_SLOTS.allyFront, element: 'water' });
    }
    for (let i = 0; i < 4; i += 1) {
      vfx.trigger(
        { id: `r2_ally_${i}`, kind: 'weakness_add', sourceId: 'f0', targetId: 'a1', value: 1, effectiveness: null, label: `印 +${i + 1}` },
        { targetPos: allyBackPos, sourcePos: foePos, element: 'earth' },
      );
    }

    const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
    const plateLeft = plate.cx - plate.width * 0.5;
    const plateRight = plate.cx + plate.width * 0.5;
    const rail = BATTLE_FIXED_ANCHORS.turnOrderRail;
    const spy = createTextSpyCanvasCtx();

    let sawCorrodeLabel = false;
    let sawFakeWeakLabel = false;
    for (let t = 0; t <= 620; t += 40) {
      spy.clearTexts();
      vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height);
      for (const item of spy.texts) {
        if (item.text.includes('蚀')) sawCorrodeLabel = true;
        if (item.text.startsWith('弱+')) sawFakeWeakLabel = true;

        const halfW = Math.max(24, item.text.length * item.fontSize * 0.42);
        const halfH = item.fontSize * 0.55;
        const hitsPlate =
          item.x + halfW > plateLeft &&
          item.x - halfW < plateRight &&
          item.y + halfH > plate.y &&
          item.y - halfH < plate.y + plate.height;
        expect(hitsPlate).toBe(false);

        const hitsRail =
          item.y - halfH < rail.y + 19 &&
          item.x + halfW > rail.x - 210 &&
          item.x - halfW < rail.x + 210;
        expect(hitsRail).toBe(false);
      }

      // Check zero pairwise text-box overlap across all active callouts
      for (let i = 0; i < spy.texts.length; i += 1) {
        for (let j = i + 1; j < spy.texts.length; j += 1) {
          const a = spy.texts[i]!;
          const b = spy.texts[j]!;
          const minX = Math.max(24, a.text.length * a.fontSize * 0.42) + Math.max(24, b.text.length * b.fontSize * 0.42);
          const overlapX = Math.abs(a.x - b.x) < minX;
          const overlapY = Math.abs(a.y - b.y) < 18;
          expect(overlapX && overlapY).toBe(false);
        }
      }
      vfx.update(0.04);
    }

    expect(sawCorrodeLabel).toBe(true);
    expect(sawFakeWeakLabel).toBe(false);
  });

  // Round 2 [L-1] + [L-4] + [L-5] + [P-1]: Stairs prompt text centered, AOE intent respects label, codex rect only queried on bind_success
  it('centers stairs prompt text inside pill, respects M2 AOE intent label, and avoids per-event getBoundingClientRect thrash', () => {
    const sceneSrc = fs.readFileSync(path.resolve('src/scenes/ExploreScene.ts'), 'utf8');

    // [L-1] Stale hardcoded 534.5 text Y inside drawStairsPromptPill must be gone
    const stairsFn = sceneSrc.slice(sceneSrc.indexOf('private drawStairsPromptPill'), sceneSrc.indexOf('private getBackdropDungeonKey'));
    expect(stairsFn).not.toContain('534.5');
    expect(stairsFn).toContain('pillY + pillH * 0.5');

    // [L-4] Chasing pill flips ABOVE enemy tile when player stands immediately south
    const encCy = 300;
    const tileSize = 56;
    const flippedY = computeEncounterStatusPillY({ x: 5, y: 4 }, { x: 5, y: 5 }, encCy, tileSize, 20);
    expect(flippedY + 20).toBeLessThan(encCy - tileSize * 0.5);
    const normalY = computeEncounterStatusPillY({ x: 5, y: 6 }, { x: 5, y: 5 }, encCy, tileSize, 20);
    expect(normalY).toBeGreaterThan(encCy + tileSize * 0.5);

    // [L-5] Sweep intent must honor intent.label (e.g. 后排85%) instead of hardcoding 后排60%
    const sweepBlock = sceneSrc.slice(sceneSrc.indexOf("case 'sweep':"), sceneSrc.indexOf("case 'attack':"));
    expect(sweepBlock).toContain('intent.label');

    // [P-1] getBoundingClientRect must only run when battleEv.kind === 'bind_success'
    const feedbackFn = sceneSrc.slice(
      sceneSrc.indexOf('private triggerBattleEventFeedback'),
      sceneSrc.indexOf('private redrawStage'),
    );
    expect(feedbackFn).toMatch(/bind_success[\s\S]*getBoundingClientRect/);
  });

  // Round 2 [C-1] + [C-2] + [C-3] + [C-4]: Explored wall rim contrast >= 3.0:1 and zero subtle-border/opacity violations
  it('enforces >= 3.0:1 explored wall rims, non-dimmed disabled button borders, standalone strong borders, and bright amber codex pct', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const rimMatch = /withAlpha\(PALETTE\.textMuted,\s*isVisible\s*\?\s*0\.96\s*:\s*(0\.\d+)\)/.exec(tilesSrc);
    expect(Number.parseFloat(rimMatch?.[1] ?? '0')).toBeGreaterThanOrEqual(0.85);

    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const extractBlock = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
      return m?.[1] ?? '';
    };

    expect(extractBlock('.nc-btn:disabled,\n.nc-btn--active:disabled')).not.toMatch(/opacity:\s*0\.[0-7]/);
    expect(extractBlock('.nc-codex-empty')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-affix-card')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-codex-card-floor')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-settlement-metric')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-settlement-bound-box')).toContain('--nc-border-strong');
    expect(extractBlock('.nc-codex-btn-pct')).toContain('--nc-amber-bright');
    expect(extractBlock('.nc-codex-card--skipped')).not.toMatch(/opacity:\s*0\.[0-8]/);
    expect(extractBlock('.nc-codex-card--skipped.nc-codex-card--selected')).toContain('--nc-amber-bright');
    expect(css).toContain('.nc-party-slot:disabled');
  });

  // Round 2 [P-2] + [P-3] + [P-4]: Memoized dungeon snapshot, cached vignette/lantern glow, and 60 FPS VFX cap
  it('memoizes unchanged dungeon ViewModel, caches idle vignette/lantern glow gradients, and caps VFX redraws at 60 FPS', () => {
    // [P-2] Unchanged RunState dungeon must reuse exact DungeonView reference across mute toggles
    const run = createRun(20261128, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    let muted = false;
    const source = createLiveViewModelSource(() => run, {
      content: CONTENT_PACK,
      getAudioMuted: () => muted,
    });
    const snap1 = source.getSnapshot();
    muted = true;
    const snap2 = source.getSnapshot();
    expect(snap2.dungeon).toBe(snap1.dungeon);

    // [P-3] Idle explore frame with cached dungeon + 4 lanterns must allocate <= 3 radial gradients per frame
    dom = installFakeDom();
    const cells = [];
    for (let y = 0; y < 12; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const walkable = x > 1 && x < 14 && y > 1 && y < 10;
        const hasLantern = !walkable && ((x === 5 || x === 10) && (y === 1 || y === 10));
        cells.push({ x, y, walkable, fog: 'visible' as const, marker: 'none' as const, hasLantern });
      }
    }
    const dungeon = { width: 16, height: 12, playerX: 7, playerY: 5, cells };
    const warmup = createTextSpyCanvasCtx();
    drawDungeonViewport(warmup.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 0);
    const frame2 = createTextSpyCanvasCtx();
    drawDungeonViewport(frame2.ctx, dungeon, VIEWPORT.width, VIEWPORT.height, 0.25);
    expect(frame2.radialGradientCalls).toBeLessThanOrEqual(3);

    // [P-4] 120Hz monitor ticks (8.3ms) during active VFX stay capped at 60 FPS, while 60Hz VSync jitter (16.4ms) never drops to 30 FPS
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: true,
        codexOpen: false,
        settlementOpen: false,
        reducedMotion: false,
        frameAccumSec: 0.0083,
        intervalSec: 1 / 24,
      }),
    ).toBe(false);
    expect(
      shouldIdleRedrawStage({
        stageDirty: false,
        hasActiveVfx: true,
        codexOpen: false,
        settlementOpen: false,
        reducedMotion: false,
        frameAccumSec: 0.0164,
        intervalSec: 1 / 24,
      }),
    ).toBe(true);
  });

  // Round 2 [User Relic & Codex Clarity] + [L-7] + [L-8] + [G-5]:
  // Non-X combat emblem, explicit charge/depleted labels, fainted party label, settlement 7+ overflow, concise shrine whisper, Codex floor filter + skip toggle
  it('clarifies relic charges/depleted states, avoids X-like combat emblem, shows fainted/7+ overflow, concise topbar/whisper, and supports Codex floor filter & skip markers', () => {
    // 1. Combat relic emblem must draw an upright blade (uses fill()), NOT crossed diagonal X lines
    const emSpy = createTextSpyCanvasCtx();
    let fills = 0;
    const rawCtx = emSpy.ctx as unknown as Record<string, (...args: unknown[]) => void>;
    const origFill = rawCtx.fill!;
    rawCtx.fill = (...args: unknown[]) => { fills += 1; origFill(...args); };
    drawRelicCategoryEmblem(emSpy.ctx, 'combat', 8, 8, 16);
    expect(fills).toBeGreaterThanOrEqual(1);
    const emblemsSrc = fs.readFileSync(path.resolve('src/render/emblems.ts'), 'utf8');
    const combatCase = emblemsSrc.slice(emblemsSrc.indexOf("case 'combat':"), emblemsSrc.indexOf("case 'dungeon':"));
    expect(combatCase).not.toContain('lineTo(0.74 * r, 0.74 * r)');

    // 2. HUD relic bar displays explicit "余2次", "已耗尽", "未生效" with consistent popover copy, and fainted party slot displays "已退场"
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    const snap = createPreviewViewModelSource('dungeon').getSnapshot();
    hud.update(
      {
        ...snap,
        party: snap.party.map((u, idx) => (idx === 1 ? { ...u, hp: 0 } : u)),
        relics: [
          { id: 'r1', name: '青铜夜灯', category: 'dungeon', upside: 'u', downside: 'd', charges: null, active: true },
          { id: 'r2', name: '半璧契符', category: 'pact', upside: 'u', downside: 'd', charges: 2, active: true },
          { id: 'r3', name: '残灰香炉', category: 'combat', upside: 'u', downside: 'd', charges: 0, active: false },
          { id: 'r4', name: '寂铜古印', category: 'combat', upside: 'u', downside: 'd', charges: null, active: false },
          { id: 'r5', name: '裂纹编磬', category: 'combat', upside: 'u', downside: 'd', charges: 2, active: false },
        ],
      },
      { isPreview: false },
    );
    const chargeBadges = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-relic-charge'));
    expect(chargeBadges.map((b) => b.textContent)).toEqual(['余2次', '已耗尽', '未生效', '已耗尽']);
    const hpTexts = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-hp-text'));
    expect(hpTexts[1]?.textContent).toContain('已退场');

    // Verify popover footer stays consistent with slot badges when active === false (passive vs charged)
    const relicListEl = dom.host.findByClass('nc-relic-list');
    const relicSlots = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-relic-slot'));
    const origClosest = relicSlots[3]!.closest.bind(relicSlots[3]!);
    relicSlots[3]!.closest = () => relicSlots[3]!;
    relicSlots[4]!.closest = () => relicSlots[4]!;
    const listListeners = (relicListEl as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })?.listeners ?? [];
    for (const l of listListeners) {
      if (l.type === 'click') l.listener({ target: relicSlots[3] });
    }
    const popFootSpans = dom.host.findByClass('nc-relic-pop-foot')?.children ?? [];
    expect(popFootSpans.map((s) => s.textContent)).toEqual(['机制：被动常驻', '○ 未生效']);
    for (const l of listListeners) {
      if (l.type === 'click') l.listener({ target: relicSlots[4] });
    }
    expect(popFootSpans.map((s) => s.textContent)).toEqual(['限次已耗尽（下局重置）', '○ 本局已耗尽']);
    relicSlots[3]!.closest = origClosest;
    hud.destroy();

    // 3. Settlement overlay shows "+ 其余 2 种" overflow pill when 8 beasts are newly bound
    const settle = mountSettlementOverlay(dom.host as unknown as HTMLElement);
    const eightBeasts = Array.from({ length: 8 }, (_, i) => ({
      speciesId: `sp_${i}`,
      name: `夜兽${i + 1}`,
      clan: 'echo' as const,
      element: 'metal' as const,
    }));
    settle.update(
      {
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        turnsElapsed: 120,
        newlyBoundSpecies: eightBeasts.map((b) => b.name),
        newlyBoundBeasts: eightBeasts,
        relicsCollected: 3,
      },
      snap.codex,
      false,
    );
    const boundListTexts = (dom.host.findByClass('nc-settlement-bound-list')?.children ?? [])
      .map((c) => c.textContent)
      .join(' ');
    expect(boundListTexts).toContain('其余 2 种');
    settle.destroy();

    // 4. Live floorTitle drops redundant "第 X 层 · " prefix and shrine_claimed whisper stays concise
    const liveRun = createRun(20261128, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
    const firstRelic = CONTENT_PACK.relics[0]!;
    const shrineVm = projectRunStateToViewModel(
      {
        ...liveRun,
        relics: [{ id: firstRelic.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
        lastEvents: [{ type: 'shrine_claimed', shrineId: 's1', pos: { x: 2, y: 2 } }],
      },
      { content: CONTENT_PACK },
    );
    expect(shrineVm.dungeon.floorTitle).not.toMatch(/^第 \d+ 层/);
    expect(shrineVm.latestEventLine).toContain(`「${firstRelic.name}」`);
    expect((shrineVm.latestEventLine ?? '').length).toBeLessThanOrEqual(42);

    // 5. Codex exposes floor filter chips, clan tactical roles on cards, and "暂不追寻" skip toggle for unbound beasts
    const codex = mountCodexModal(dom.host as unknown as HTMLElement);
    codex.open(shrineVm.codex);
    const floorFilterBtns = dom.host.findAll((el) => el.dataset.filterKind === 'floor');
    expect(floorFilterBtns.length).toBeGreaterThanOrEqual(6);
    const roleTags = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-codex-card-role'));
    expect(roleTags.length).toBeGreaterThan(0);
    // Click "定位" to jump to the next unbound target, which exposes the skip toggle in the detail pane
    const locateBtn = dom.host.findByClass('nc-codex-guide-btn');
    const clickListeners = (locateBtn as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })?.listeners ?? [];
    for (const l of clickListeners) {
      if (l.type === 'click') l.listener({ target: locateBtn });
    }
    const skipBtn = dom.host.findByClass('nc-codex-skip-btn');
    expect(skipBtn).not.toBeNull();
    codex.destroy();
  });

  it('separates Codex first screen into distinct 3-state sections (bound -> seen -> undiscovered -> skipped), supports collapsible mist, and scales minimap on 1920x1080 resize', () => {
    const dom = installFakeDom();
    try {
      // 1. Codex 3-state section order, distinct classes & badges, collapsible mist, and auto-expand on locate
      const codex = mountCodexModal(dom.host as unknown as HTMLElement);
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      codex.open(snap.codex);

      const sections = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-codex-section'));
      expect(sections.map((s) => s.dataset.codexTier)).toEqual(['bound', 'seen', 'undiscovered']);

      const boundCards = sections[0]?.findAll((el) => el.className.split(/\s+/).includes('nc-codex-card')) ?? [];
      const seenCards = sections[1]?.findAll((el) => el.className.split(/\s+/).includes('nc-codex-card')) ?? [];
      const undiscoveredCards =
        sections[2]?.findAll((el) => el.className.split(/\s+/).includes('nc-codex-card')) ?? [];

      expect(boundCards.length).toBe(5);
      expect(seenCards.length).toBe(3);
      expect(undiscoveredCards.length).toBe(CONTENT_PACK.species.length - 8);
      expect(boundCards.every((c) => c.className.includes('nc-codex-card--bound'))).toBe(true);
      expect(seenCards.every((c) => c.className.includes('nc-codex-card--seen'))).toBe(true);
      expect(undiscoveredCards.every((c) => c.className.includes('nc-codex-card--undiscovered'))).toBe(true);
      expect(boundCards[0]?.findByClass('nc-codex-card-bound')?.textContent).toBe('✓ 已契');
      expect(seenCards[0]?.findByClass('nc-codex-card-bound')?.textContent).toBe('◎ 待契');
      expect(undiscoveredCards[0]?.findByClass('nc-codex-card-bound')?.textContent).toBe('◇ 未遇');
      // Default selected card is the very first bound beast at top-left, never a grey undiscovered box
      expect(boundCards[0]?.className).toContain('nc-codex-card--selected');

      // Select an undiscovered card first, then collapse the undiscovered mist section -> selection must fall back to a visible card
      const gridEl = dom.host.findByClass('nc-codex-sections');
      const gridListeners =
        (gridEl as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      const firstUndiscCard = undiscoveredCards[0]!;
      const origUndiscClosest = firstUndiscCard.closest.bind(firstUndiscCard);
      firstUndiscCard.closest = (sel?: string) =>
        sel?.includes('data-species-id') ? firstUndiscCard : null;
      for (const l of gridListeners) {
        if (l.type === 'click') l.listener({ target: firstUndiscCard });
      }
      firstUndiscCard.closest = origUndiscClosest;
      expect(dom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe(
        firstUndiscCard.dataset.speciesId,
      );

      const toggleBtn = dom.host.findByClass('nc-codex-section-toggle');
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
      const origToggleClosest = toggleBtn!.closest.bind(toggleBtn!);
      toggleBtn!.closest = (sel?: string) =>
        sel?.includes('data-toggle-undiscovered') ? toggleBtn! : null;
      for (const l of gridListeners) {
        if (l.type === 'click') l.listener({ target: toggleBtn });
      }
      toggleBtn!.closest = origToggleClosest;
      const afterCollapseToggle = dom.host.findByClass('nc-codex-section-toggle');
      expect(afterCollapseToggle?.getAttribute('aria-expanded')).toBe('false');
      expect(dom.host.findByClass('nc-codex-section-collapsed-note')).not.toBeNull();
      expect(
        dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-codex-card--undiscovered')).length,
      ).toBe(0);
      // Fallback selection must land on a visible card (first bound beast) rather than the hidden undiscovered card
      expect(dom.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe(
        boundCards[0]?.dataset.speciesId,
      );

      // Clicking "定位" auto-expands undiscovered if needed and selects nextTarget
      const locateBtn = dom.host.findByClass('nc-codex-guide-btn');
      const locateListeners =
        (locateBtn as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      for (const l of locateListeners) {
        if (l.type === 'click') l.listener({ target: locateBtn });
      }
      expect(
        dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-codex-card--undiscovered')).length,
      ).toBe(CONTENT_PACK.species.length - 8);
      const selectedAfterLocate = dom.host.findByClass('nc-codex-card--selected');
      expect(selectedAfterLocate?.dataset.speciesId).toBe(snap.codex.nextTarget?.speciesId);

      // Marking the selected unbound beast as "暂不追寻" moves it into the 4th 'skipped' tier
      const detailPane = dom.host.findByClass('nc-codex-detail-pane');
      const skipBtn = dom.host.findByClass('nc-codex-skip-btn');
      expect(skipBtn).not.toBeNull();
      const origSkipClosest = skipBtn!.closest.bind(skipBtn!);
      skipBtn!.closest = (sel?: string) =>
        sel?.includes('data-skip-species-id') ? skipBtn! : null;
      const detailListeners =
        (detailPane as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      for (const l of detailListeners) {
        if (l.type === 'click') l.listener({ target: skipBtn });
      }
      skipBtn!.closest = origSkipClosest;
      const sectionsWithSkip = dom.host.findAll((el) =>
        el.className.split(/\s+/).includes('nc-codex-section'),
      );
      expect(sectionsWithSkip.map((s) => s.dataset.codexTier)).toEqual([
        'bound',
        'seen',
        'undiscovered',
        'skipped',
      ]);
      codex.destroy();

      // 2. CSS contrast, easing, reduced-motion, badge clearance, and compact cascade assertions
      const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
      expect(css).toContain('--nc-ease-ink:');
      expect(css).toContain('.nc-codex-card--seen');
      expect(css).toContain('.nc-codex-card--seen.nc-codex-card--selected');
      expect(css).toContain('.nc-codex-card--undiscovered.nc-codex-card--selected');
      expect(css).toMatch(/\.nc-minimap-panel\s*\{\s*width:\s*236px;/);
      // Reduced-motion must preserve static .nc-party-slot--active elevation (never put transform: none on .nc-party-slot)
      const rmMatch = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css);
      expect(rmMatch).not.toBeNull();
      const rmBlock = rmMatch?.[1] ?? '';
      expect(rmBlock).toContain('.nc-binding-meter-fill');
      expect(rmBlock).toContain('.nc-bar-hp');
      expect(rmBlock).not.toMatch(/\.nc-party-slot[^{]*\{[^}]*transform:\s*none/);
      // Compact .nc-codex-guide-bar override must appear AFTER base .nc-codex-guide-bar rule so it is not shadowed
      const baseGuideIdx = css.indexOf('.nc-codex-guide-bar {');
      const compactGuideIdx = css.lastIndexOf('.nc-codex-guide-bar {');
      expect(compactGuideIdx).toBeGreaterThan(baseGuideIdx);

      // 3. Responsive minimap canvas scales across 1024x640 -> 1280x720 -> 1920x1080 on resize (including resize while hidden in battle)
      const winObj = (globalThis as { window: { innerWidth: number; innerHeight: number } }).window;
      const hud = mountHud(dom.host as unknown as HTMLElement);
      const resizeListeners = dom.windowListeners
        .filter((entry) => entry.type === 'resize')
        .map((entry) => entry.listener);

      winObj.innerWidth = 1024;
      winObj.innerHeight = 640;
      hud.update(snap, { isPreview: false });
      const mmCanvas = dom.host.findByClass('nc-minimap-canvas');
      expect(mmCanvas?.style.width).toBe('152px');
      expect(mmCanvas?.style.height).toBe('112px');

      winObj.innerWidth = 1280;
      winObj.innerHeight = 720;
      for (const fn of resizeListeners) fn({});
      expect(mmCanvas?.style.width).toBe('164px');
      expect(mmCanvas?.style.height).toBe('126px');

      // Enter battle (minimap hidden), resize to 1920x1080, then exit battle -> minimap must repaint to 208x160
      const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(battleSnap, { isPreview: false });
      expect(dom.host.findByClass('nc-minimap-panel')?.hidden).toBe(true);
      winObj.innerWidth = 1920;
      winObj.innerHeight = 1080;
      for (const fn of resizeListeners) fn({});
      hud.update(snap, { isPreview: false });
      expect(mmCanvas?.style.width).toBe('208px');
      expect(mmCanvas?.style.height).toBe('160px');

      hud.destroy();
    } finally {
      dom.restore();
    }
  });

  it('verifies step glide easeOutQuint, enemy trailing HP bar decay, Codex UI sound callbacks, back-row default skill routing, and QHD/narrow scaling CSS', () => {
    // 1. easeOutQuint step glide curve, NaN/non-positive guards & reducedMotion instant snap
    const mid = interpolateStepGlide({ x: 2, y: 3 }, { x: 3, y: 3 }, 0.03, 0.115, false);
    expect(mid.x).toBeGreaterThan(2.5); // easeOutQuint accelerates decisively past linear (~2.26)
    expect(mid.x).toBeLessThan(3);
    expect(mid.y).toBe(3);
    expect(interpolateStepGlide({ x: 2, y: 3 }, { x: 3, y: 3 }, 0.115, 0.115, false)).toEqual({ x: 3, y: 3 });
    expect(interpolateStepGlide({ x: 2, y: 3 }, { x: 3, y: 3 }, 0.01, 0.115, true)).toEqual({ x: 3, y: 3 });
    expect(interpolateStepGlide({ x: 2, y: 3 }, { x: 3, y: 3 }, Number.NaN, 0.115, false)).toEqual({ x: 3, y: 3 });
    expect(interpolateStepGlide({ x: 2, y: 3 }, { x: 3, y: 3 }, 0.02, 0, false)).toEqual({ x: 3, y: 3 });

    // 2. Trailing enemy HP catch-up bar decays smoothly on damage, converges cleanly to exact target, and snaps on heal/reducedMotion/NaN
    let cur = stepTrailingBarValue(100, 60, 0.05, false);
    expect(cur).toBeLessThan(100);
    expect(cur).toBeGreaterThan(60);
    for (let i = 0; i < 40 && cur > 60; i += 1) {
      cur = stepTrailingBarValue(cur, 60, 0.016, false);
    }
    expect(cur).toBe(60);
    expect(stepTrailingBarValue(100, 60, 0.05, true)).toBe(60);
    expect(stepTrailingBarValue(Number.NaN, 60, 0.05, false)).toBe(60);
    expect(stepTrailingBarValue(60, 80, 0.05, false)).toBe(80); // heal snaps immediately

    // 3. Back-row skill default dispatch omits targetIndex unless user manually tabbed/clicked
    expect(
      resolveSkillDispatchTargetIndex({
        skillRowTarget: 'back',
        selectedTargetIndex: 0,
        hasManualTargetSelection: false,
      }),
    ).toBeUndefined();
    expect(
      resolveSkillDispatchTargetIndex({
        skillRowTarget: 'back',
        selectedTargetIndex: 0,
        hasManualTargetSelection: true,
      }),
    ).toBe(0);
    expect(
      resolveSkillDispatchTargetIndex({
        skillRowTarget: 'front',
        selectedTargetIndex: 1,
        hasManualTargetSelection: false,
      }),
    ).toBe(1);

    // 4. liveAdapter checks back-row enemy stacks for rowTarget='back' target-stack skills when no manual target override is active
    const baseRun = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const echoSnapDef = CONTENT_PACK.skills.find((s) => s.id === 'echo_snap');
    expect(echoSnapDef?.rowTarget).toBe('back');
    const frontFoe = { ...baseRun.party.members[0]!, uid: 'foe_front', row: 'front' as const, statuses: [] };
    const backFoeWithEcho = {
      ...baseRun.party.members[0]!,
      uid: 'foe_back',
      row: 'back' as const,
      statuses: [{ id: 'echo', stacks: 2, duration: 2 }],
    };
    const allyWithEchoSnap = {
      ...baseRun.party.members[0]!,
      skillIds: ['echo_bell', 'echo_snap'],
    };
    const backSnipeState: RunState = {
      ...baseRun,
      phase: 'battle',
      party: { ...baseRun.party, members: [allyWithEchoSnap], activeIndex: 0 },
      battle: {
        encounterId: 'enc_test',
        turn: 1,
        awaitingAction: 'player',
        enemies: [frontFoe, backFoeWithEcho],
        isBoss: false,
        enemyIntents: [],
        pactTargetUid: 'foe_front',
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactFactors: {
          chanceBp: 4500,
          weakness: 0,
          sameClanCount: 1,
          hostility: 10,
          bondCondition: null,
          conditionMet: true,
          breakdown: { baseBp: 4500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
        },
      },
    };
    const vmAutoBack = projectRunStateToViewModel(backSnipeState, { content: CONTENT_PACK });
    const snapSlotAuto = vmAutoBack.battle?.activeSkills?.find((s) => s.id === 'echo_snap');
    expect(snapSlotAuto?.rowTarget).toBe('back');
    expect(snapSlotAuto?.castable).toBe(true);
    // Explicitly targeting front foe (0 echo stacks) marks echo_snap blocked
    const vmManualFront = projectRunStateToViewModel(backSnipeState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vmManualFront.battle?.activeSkills?.find((s) => s.id === 'echo_snap')?.castable).toBe(false);

    // 5. Settlement & Codex reflect live starter HP/ATK/DEF bonus from M2-E
    const gameoverVm = projectRunStateToViewModel(
      { ...baseRun, phase: 'gameover' },
      { content: CONTENT_PACK },
    );
    expect(gameoverVm.codex.globalBonusSummary).toContain('开局气血/攻/防');
    expect(gameoverVm.settlement?.carryoverBullets?.join(' ')).toContain('开局全队气血/攻击/防御');

    // 6. Codex UI click audio callback emits 'focus' & 'confirm' cleanly
    const dom = installFakeDom();
    try {
      const uiSounds: Array<'focus' | 'confirm'> = [];
      const codex = mountCodexModal(dom.host as unknown as HTMLElement, undefined, {
        onUiSound: (variant) => uiSounds.push(variant),
      });
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      codex.open(snap.codex);
      const guideBtns = dom.host.findAll((el) =>
        el.className.split(/\s+/).includes('nc-codex-guide-btn'),
      );
      const locateBtn = guideBtns[0];
      const missingBtn = guideBtns[1];
      const locateListeners =
        (locateBtn as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      for (const l of locateListeners) {
        if (l.type === 'click') l.listener({ target: locateBtn });
      }
      const missingListeners =
        (missingBtn as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      for (const l of missingListeners) {
        if (l.type === 'click') l.listener({ target: missingBtn });
      }
      expect(uiSounds).toEqual(['confirm', 'focus']);
      codex.destroy();
    } finally {
      dom.restore();
    }

    // 7. CSS easing & QHD/narrow responsive breakpoints
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    expect(css).toContain('@media (min-width: 2160px)');
    expect(css).toContain('@media (max-width: 1000px)');
    expect(css).toContain('.nc-relic-slot:active');
    expect(css).toContain('transition: transform 220ms var(--nc-ease-ink);');
  });

  it('projects Codex baseStats/skills & v1.3 flat-stat affix polarity, renders battle back-row tag + skill popover, and de-overlaps 8 back-foe burst callouts', () => {
    // 1. Codex baseStats & innate skills projected for discovered entries only, hidden on undiscovered
    const run = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const revealedEntry = vm.codex.entries.find((e) => e.speciesId === 'echo_eave');
    const hiddenEntry = vm.codex.entries.find((e) => !e.discovered && e.boundCount === 0);
    expect(revealedEntry?.baseStats?.maxHp).toBeGreaterThan(0);
    expect(revealedEntry?.skills?.length).toBeGreaterThanOrEqual(2);
    expect(revealedEntry?.skills?.some((s) => s.rowTarget === 'back')).toBe(true);
    expect(hiddenEntry?.baseStats).toBeUndefined();
    expect(hiddenEntry?.skills).toBeUndefined();

    // 2. v1.3 flat-stat affix polarity (hpFlat/atkFlat/defFlat) classifies tradeoff & cursed accurately
    const flatContent = {
      ...CONTENT_PACK,
      affixes: [
        ...CONTENT_PACK.affixes,
        {
          id: 'afx_flat_tradeoff',
          name: '厚壳迟步',
          description: '气血 +14，速度 -2',
          rarity: 'common' as const,
          statMod: { hpFlat: 14, spdFlat: -2 },
          effects: [],
        },
        {
          id: 'afx_flat_cursed',
          name: '脆骨',
          description: '防御 -3',
          rarity: 'common' as const,
          statMod: { defFlat: -3 },
          effects: [],
        },
      ],
    };
    const withFlatAffixes: RunState = {
      ...run,
      party: {
        ...run.party,
        members: [{ ...run.party.members[0]!, affixes: ['afx_flat_tradeoff', 'afx_flat_cursed'] }],
      },
    };
    const flatVm = projectRunStateToViewModel(withFlatAffixes, { content: flatContent });
    expect(flatVm.party[0]?.affixes.map((a) => a.polarity)).toEqual(['tradeoff', 'cursed']);

    // 3. Codex modal renders baseStats + innate skills; HUD renders back-row tag + instant skill hover popover
    const dom = installFakeDom();
    try {
      const codex = mountCodexModal(dom.host as unknown as HTMLElement);
      codex.open(vm.codex);
      expect(dom.host.findByClass('nc-codex-stats-grid')).not.toBeNull();
      expect(dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-codex-skill-card')).length).toBeGreaterThanOrEqual(2);
      // Updating open codex with revised baseStats must bypass stale signature cache and re-render detail panel
      const revisedCodex = {
        ...vm.codex,
        entries: vm.codex.entries.map((entry) =>
          entry.discovered && entry.baseStats
            ? { ...entry, baseStats: { ...entry.baseStats, maxHp: 999 } }
            : entry,
        ),
      };
      codex.update(revisedCodex);
      const statTextAfterUpdate = dom.host
        .findAll((el) => el.className.split(/\s+/).includes('nc-codex-stat-val'))
        .map((el) => el.textContent);
      expect(statTextAfterUpdate).toContain('999');
      codex.destroy();

      const hud = mountHud(dom.host as unknown as HTMLElement, {
        onUseSkill: vi.fn(),
        onAttemptPact: vi.fn(),
        onCycleTarget: vi.fn(),
      });
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
      const battleWithBackSkill: UiViewModel = {
        ...previewBattle,
        battle: {
          ...previewBattle.battle!,
          livingFoeCount: 2,
          activeSkills: [
            {
              id: 'echo_bell',
              name: '檐铃惊夜',
              keyHint: 'J',
              skillIndex: 0,
              rowTarget: 'back',
              castable: true,
              description: '越过前锋直击后排敌兽并附加 1 层鸣。',
            },
            {
              id: 'echo_snap',
              name: '断弦绝响',
              keyHint: 'K',
              skillIndex: 1,
              rowTarget: 'back',
              costTag: '鸣×2',
              castable: false,
              blockedReason: '需目标「鸣」×2',
              description: '引爆后排敌兽全部鸣层造成爆发伤害。',
            },
          ],
        },
      };
      hud.update(battleWithBackSkill, { isPreview: false });
      const skillWraps = dom.host.findAll((el) =>
        el.className.split(/\s+/).includes('nc-skill-slot'),
      );
      const skillBtns = dom.host.findAll(
        (el) => el.tagName === 'BUTTON' && el.dataset.skillSlot !== undefined,
      );
      expect(skillBtns[0]?.textContent).toBe('[J] 檐铃惊夜·后');
      const skill1FullText = [
        skillBtns[1]?.textContent ?? '',
        ...(skillBtns[1]?.children.map((c) => c.textContent) ?? []),
      ].join('');
      expect(skill1FullText).toBe('[K] 断弦绝响·后·鸣×2·火 ✕');
      expect(skillBtns[1]?.disabled).toBe(true);
      expect(skillWraps[1]?.className).toContain('nc-skill-slot--disabled');

      // Hovering disabled [K]'s wrapper opens the instant skill popover with blocked reason & back-row badge
      const actionsEl = dom.host.findByClass('nc-battle-actions');
      const actionsListeners =
        (actionsEl as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      const wrap1 = skillWraps[1]!;
      const origClosest = wrap1.closest.bind(wrap1);
      wrap1.closest = (sel?: string) => (sel?.includes('data-skill-slot') ? wrap1 : null);
      for (const l of actionsListeners) {
        if (l.type === 'mouseover') l.listener({ target: wrap1 });
      }
      const popover = dom.host.findByClass('nc-skill-popover');
      expect(popover?.hidden).toBe(false);
      expect(dom.host.findByClass('nc-skill-pop-title')?.textContent).toBe('[K] 断弦绝响');
      expect(dom.host.findByClass('nc-skill-pop-status')?.hidden).toBe(false);
      expect(dom.host.findByClass('nc-skill-pop-status')?.textContent).toContain('需目标「鸣」×2');

      // Moving mouse off unrelated non-skill button ([Tab]) must NOT clobber open skill popover
      const targetBtnEl = dom.host.findByClass('nc-battle-action-btn--target');
      for (const l of actionsListeners) {
        if (l.type === 'mouseout') l.listener({ target: targetBtnEl, relatedTarget: null });
      }
      expect(popover?.hidden).toBe(false);

      // Escape key dismisses open skill popover (WCAG 1.4.13)
      for (const l of dom.windowListeners) {
        if (l.type === 'keydown') {
          l.listener({
            key: 'Escape',
            defaultPrevented: false,
            repeat: false,
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            target: null,
            preventDefault: vi.fn(),
          });
        }
      }
      expect(popover?.hidden).toBe(true);

      // 3-skill -> hover [L] (slot 2) -> swap to 2-skill -> swap back to 3-skill must NOT resurrect ghost popover
      const battleWith3Skills: UiViewModel = {
        ...battleWithBackSkill,
        battle: {
          ...battleWithBackSkill.battle!,
          activeSkills: [
            ...battleWithBackSkill.battle!.activeSkills!,
            {
              id: 'moss_soothe',
              name: '冷苔润契',
              keyHint: 'L',
              skillIndex: 2,
              costTag: '冷2',
              castable: true,
              description: '压低敌意并回气血。',
            },
          ],
        },
      };
      hud.update(battleWith3Skills, { isPreview: false });
      const wrap2 = skillWraps[2]!;
      const origClosest2 = wrap2.closest.bind(wrap2);
      wrap2.closest = (sel?: string) => (sel?.includes('data-skill-slot') ? wrap2 : null);
      for (const l of actionsListeners) {
        if (l.type === 'mouseover') l.listener({ target: wrap2 });
      }
      expect(popover?.hidden).toBe(false);
      // Swap to 2-skill beast (slot 2 disappears), then back to 3-skill beast without mouseout
      hud.update(battleWithBackSkill, { isPreview: false });
      expect(popover?.hidden).toBe(true);
      hud.update(battleWith3Skills, { isPreview: false });
      expect(popover?.hidden).toBe(true);
      wrap2.closest = origClosest2;

      // Re-open [K] and verify explicit mouseout hides popover cleanly
      for (const l of actionsListeners) {
        if (l.type === 'mouseover') l.listener({ target: wrap1 });
      }
      expect(popover?.hidden).toBe(false);
      for (const l of actionsListeners) {
        if (l.type === 'mouseout') l.listener({ target: wrap1, relatedTarget: null });
      }
      expect(popover?.hidden).toBe(true);
      wrap1.closest = origClosest;
      hud.destroy();
    } finally {
      dom.restore();
    }

    // 4. 8 simultaneous burst callouts on back-row foe never touch vertically (< 30px) or cover back-foe mini-plate (y > 382 at x > 860)
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    const spy = createTextSpyCanvasCtx();
    const backPos = BATTLE_STAGE_SLOTS.foeBack;
    const burstEvents = [
      { id: 'b1', kind: 'hit' as const, sourceId: 'a1', targetId: 'f2', value: 9, effectiveness: 'disadvantage' as const, label: '' },
      { id: 'b2', kind: 'hit' as const, sourceId: 'a1', targetId: 'f2', value: 11, effectiveness: 'disadvantage' as const, label: '' },
      { id: 'b3', kind: 'shield_break' as const, sourceId: 'a1', targetId: 'f2', value: null, effectiveness: null, label: '破盾' },
      { id: 'b4', kind: 'weakness_add' as const, sourceId: 'a1', targetId: 'f2', value: 2, effectiveness: null, label: '虚弱 +2' },
      { id: 'b5', kind: 'weakness_add' as const, sourceId: 'a1', targetId: 'f2', value: 1, effectiveness: null, label: '鸣 +1' },
      { id: 'b6', kind: 'weakness_add' as const, sourceId: 'a1', targetId: 'f2', value: 1, effectiveness: null, label: '余响 +1' },
      { id: 'b7', kind: 'weakness_add' as const, sourceId: 'a1', targetId: 'f2', value: 2, effectiveness: null, label: '烬 +2' },
      { id: 'b8', kind: 'weakness_add' as const, sourceId: 'a1', targetId: 'f2', value: 1, effectiveness: null, label: '蚀 +1' },
    ];
    for (const ev of burstEvents) {
      vfx.trigger(ev, { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: backPos, element: 'metal' });
    }
    vfx.update(0.16);
    vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(spy.texts.length).toBeGreaterThanOrEqual(7);
    for (let i = 0; i < spy.texts.length; i += 1) {
      const a = spy.texts[i]!;
      // Must stay clear of back-foe mini-plate band (minX = foeFront.x + 80 = 860, y > 382)
      if (a.x > 860) {
        expect(a.y).toBeLessThanOrEqual(382);
      }
      for (let j = i + 1; j < spy.texts.length; j += 1) {
        const b = spy.texts[j]!;
        if (Math.abs(a.x - b.x) < 62) {
          expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(28);
        }
      }
    }
  });

  it('reproduces and locks down strict R6 RedTeam audit findings: 24-species preview parity, above-the-fold playstyleTip, non-overlapping popovers, WCAG contrast, and O(1) Codex card reuse', () => {
    // 1. Finding 4: Preview Codex & Settlement must align with confirmed 24-species roster and never self-contradict (entries.length === totalSpecies)
    const previewDungeon = createPreviewViewModelSource('dungeon').getSnapshot();
    const previewSettlement = createPreviewViewModelSource('settlement').getSnapshot();
    expect(previewDungeon.codex.totalSpecies).toBe(CONTENT_PACK.species.length);
    expect(previewDungeon.codex.entries.length).toBe(previewDungeon.codex.totalSpecies);
    expect(previewSettlement.settlement?.codexTotalSpecies).toBe(CONTENT_PACK.species.length);
    const boundPreview = previewDungeon.codex.entries.filter((e) => e.boundCount > 0);
    expect(boundPreview.length).toBe(previewDungeon.codex.boundSpeciesCount);
    expect(boundPreview.every((e) => e.baseStats !== undefined && (e.skills?.length ?? 0) >= 2)).toBe(true);

    // 2. Finding 3: Live Codex splits 【玩法说明】 and 弱点 cleanly onto CodexEntryView and renders playstyle highlight ABOVE 固有技能
    const run = createRun(3, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const liveVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const mossEntry = liveVm.codex.entries.find((e) => e.speciesId === 'corrode_moss') as
      | (typeof liveVm.codex.entries[number] & { playstyleTip?: string; weaknessNote?: string })
      | undefined;
    expect(mossEntry?.playstyleTip?.length ?? 0).toBeGreaterThan(8);
    expect(mossEntry?.weaknessNote?.length ?? 0).toBeGreaterThan(2);

    // 3. Finding 3 + Finding 6: Codex renders playstyle card before skills, strips duplicate 【玩法说明】 from lore DOM, AND reuses cached card nodes across filter clicks
    const dom = installFakeDom();
    try {
      const codex = mountCodexModal(dom.host as unknown as HTMLElement);
      codex.open(liveVm.codex);
      const detailPane = dom.host.findByClass('nc-codex-detail-pane');
      const playstyleEl = detailPane?.findByClass('nc-codex-playstyle-card');
      const skillListEl = detailPane?.findByClass('nc-codex-skill-list');
      expect(playstyleEl).not.toBeNull();
      expect(skillListEl).not.toBeNull();
      expect(detailPane?.findByClass('nc-detail-lore')?.textContent ?? '').not.toContain('【玩法说明】');
      // Playstyle section must precede innate skill list in detail pane child order
      const detailChildren = detailPane?.children ?? [];
      const playstyleIdx = detailChildren.findIndex((c) => c.findByClass('nc-codex-playstyle-card') !== null || c === playstyleEl);
      const skillsIdx = detailChildren.findIndex((c) => c.findByClass('nc-codex-skill-list') !== null || c === skillListEl);
      expect(playstyleIdx).toBeGreaterThanOrEqual(0);
      expect(skillsIdx).toBeGreaterThan(playstyleIdx);

      // Caching check: switching floor filter 1层 -> 全部 must reuse the exact same bound card DOM node
      const firstCardBefore = dom.host.findByClass('nc-codex-card');
      expect(firstCardBefore).not.toBeNull();
      const filterBtns = dom.host.findAll((el) => el.dataset.filterKind === 'floor');
      const floor1Btn = filterBtns.find((b) => b.dataset.filterValue === '1');
      const floorAllBtn = filterBtns.find((b) => b.dataset.filterValue === 'all');
      const filterBar = dom.host.findByClass('nc-codex-filters');
      const filterListeners =
        (filterBar as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      if (floor1Btn && floorAllBtn) {
        const orig1 = floor1Btn.closest.bind(floor1Btn);
        const origAll = floorAllBtn.closest.bind(floorAllBtn);
        floor1Btn.closest = () => floor1Btn;
        floorAllBtn.closest = () => floorAllBtn;
        for (const l of filterListeners) if (l.type === 'click') l.listener({ target: floor1Btn });
        for (const l of filterListeners) if (l.type === 'click') l.listener({ target: floorAllBtn });
        floor1Btn.closest = orig1;
        floorAllBtn.closest = origAll;
      }
      const firstCardAfter = dom.host.findByClass('nc-codex-card');
      expect(firstCardAfter).toBe(firstCardBefore);
      codex.destroy();

      // 4. Finding 1 & 2: Opening skill or relic popover sets HUD root suppression class so coach strip never collides
      const hud = mountHud(dom.host as unknown as HTMLElement, {
        onUseSkill: vi.fn(),
        onAttemptPact: vi.fn(),
        onCycleTarget: vi.fn(),
      });
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(
        {
          ...previewBattle,
          battle: {
            ...previewBattle.battle!,
            activeSkills: [
              {
                id: 'echo_bell',
                name: '檐铃惊夜',
                keyHint: 'J',
                skillIndex: 0,
                rowTarget: 'back',
                castable: true,
                description: '越排连斩后排敌兽。',
              },
            ],
          },
        },
        { isPreview: false },
      );
      const hudRoot = dom.host.findByClass('nc-hud');
      const wrap0 = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-skill-slot'))[0]!;
      const actionsEl = dom.host.findByClass('nc-battle-actions');
      const actionsListeners =
        (actionsEl as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      const origWrapClosest = wrap0.closest.bind(wrap0);
      wrap0.closest = (sel?: string) => (sel?.includes('data-skill-slot') ? wrap0 : null);
      for (const l of actionsListeners) if (l.type === 'mouseover') l.listener({ target: wrap0 });
      expect(hudRoot?.className).toContain('nc-hud--skill-open');
      for (const l of actionsListeners) if (l.type === 'mouseout') l.listener({ target: wrap0, relatedTarget: null });
      expect(hudRoot?.className).not.toContain('nc-hud--skill-open');
      wrap0.closest = origWrapClosest;

      const relicListEl = dom.host.findByClass('nc-relic-list');
      const relicSlot0 = dom.host.findByClass('nc-relic-slot')!;
      const origRelicClosest = relicSlot0.closest.bind(relicSlot0);
      relicSlot0.closest = () => relicSlot0;
      const relicListeners =
        (relicListEl as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })
          ?.listeners ?? [];
      for (const l of relicListeners) if (l.type === 'click') l.listener({ target: relicSlot0 });
      expect(hudRoot?.className).toContain('nc-hud--relic-open');
      for (const l of relicListeners) if (l.type === 'click') l.listener({ target: relicSlot0 });
      expect(hudRoot?.className).not.toContain('nc-hud--relic-open');
      relicSlot0.closest = origRelicClosest;
      hud.destroy();
    } finally {
      dom.restore();
    }

    // 5. Finding 1, 2, 5, 7 CSS invariants: non-overlapping popover anchoring, WCAG skipped-badge bg, disabled box-shadow reset, explore coach bottom
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-skill-popover\s*\{[\s\S]*?left:\s*calc\(100%\s*\+\s*12px\)/);
    expect(css).not.toMatch(/\.nc-relic-popover\s*\{[^}]*width:\s*340px/);
    expect(css).toMatch(/\.nc-btn:disabled,\s*\.nc-btn--active:disabled\s*\{[^}]*box-shadow:\s*none/);
    expect(css).toMatch(/\.nc-codex-card-bound--skipped\s*\{[^}]*background:\s*var\(--nc-ink-deep\)/);
    expect(css).toMatch(/\.nc-coach-strip--explore\s*\{[^}]*top:\s*calc\(var\(--nc-topbar-h\)\s*\+\s*10px\)/);
  });

  it('reproduces and locks down R7 RedTeam audit findings: explore toast/whisper isolation, mutual-exclusive bounded popovers, layered VFX behind plates, battle-end class cleanup, affix card cache invalidation, and preview/settlement parity', () => {
    const dom = installFakeDom();
    try {
      // H1 + H2 + H3 + M5 + M8: HUD state classes, mutual exclusion, battle-end cleanup, and compact 6-btn pact label
      const hud = mountHud(dom.host as unknown as HTMLElement, {
        onUseSkill: vi.fn(),
        onAttemptPact: vi.fn(),
        onCycleTarget: vi.fn(),
      });
      const previewExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(
        {
          ...previewExplore,
          onboarding: { mode: 'explore', stepTag: '初入夜墟 · 1/2', text: '按 WASD 探路' },
          relicToast: {
            id: 'r1',
            name: '青铜夜灯',
            category: 'dungeon',
            upside: '视野 +1',
            downside: '敌意 +6',
            totalRelics: 1,
          },
        },
        { isPreview: false },
      );
      const hudRoot = dom.host.findByClass('nc-hud');
      expect(hudRoot?.className).toContain('nc-hud--relic-toast-open');
      expect(hudRoot?.className).toContain('nc-hud--explore-coach-open');

      // Switch to 3-skill battle with targetDiffersFromPact (M8) + test H3 mutual exclusion & M5 battle-end cleanup
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(
        {
          ...previewBattle,
          battle: {
            ...previewBattle.battle!,
            livingFoeCount: 2,
            selectedTargetName: '烛烬兽',
            selectedTargetRow: 'back',
            activeSkills: [
              { id: 's1', name: '蚀苔吐雾', keyHint: 'J', skillIndex: 0, castable: true, description: '铺蚀。' },
              { id: 's2', name: '腐渊溃爆', keyHint: 'K', skillIndex: 1, costTag: '蚀×2', castable: false, blockedReason: '需蚀×2', description: '引爆。' },
              { id: 's3', name: '冷苔润契', keyHint: 'L', skillIndex: 2, costTag: '冷2', castable: true, description: '保契。' },
            ],
          },
        },
        { isPreview: false },
      );
      expect(hudRoot?.className).not.toContain('nc-hud--relic-toast-open');
      expect(hudRoot?.className).not.toContain('nc-hud--explore-coach-open');
      // M8: 6-button row uses compact pact label to stay single-row at 1280x720
      const pactBtn = dom.host.findAll((el) => el.tagName === 'BUTTON').find((b) => b.textContent.startsWith('[P]'));
      expect(pactBtn?.textContent).toMatch(/^\[P\] 契·/);

      // H3: Pin relic popover, then hover skill slot -> relic popover must auto-close (zero mutual overlap)
      const relicSlot0 = dom.host.findByClass('nc-relic-slot')!;
      const relicListEl = dom.host.findByClass('nc-relic-list');
      const origRelicClosest = relicSlot0.closest.bind(relicSlot0);
      relicSlot0.closest = () => relicSlot0;
      const relicListeners =
        (relicListEl as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })?.listeners ?? [];
      for (const l of relicListeners) if (l.type === 'click') l.listener({ target: relicSlot0 });
      expect(dom.host.findByClass('nc-relic-popover')?.hidden).toBe(false);

      const wrap0 = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-skill-slot'))[0]!;
      const actionsEl = dom.host.findByClass('nc-battle-actions');
      const origWrapClosest = wrap0.closest.bind(wrap0);
      wrap0.closest = (sel?: string) => (sel?.includes('data-skill-slot') ? wrap0 : null);
      const actionsListeners =
        (actionsEl as unknown as { listeners?: Array<{ type: string; listener: (e: unknown) => void }> })?.listeners ?? [];
      for (const l of actionsListeners) if (l.type === 'mouseover') l.listener({ target: wrap0 });
      expect(dom.host.findByClass('nc-skill-popover')?.hidden).toBe(false);
      expect(dom.host.findByClass('nc-relic-popover')?.hidden).toBe(true);
      expect(hudRoot?.className).toContain('nc-hud--skill-open');
      expect(hudRoot?.className).not.toContain('nc-hud--relic-open');

      // M5: Leaving battle while skill popover is hovered MUST clear nc-hud--skill-open on HUD root
      hud.update(previewExplore, { isPreview: false });
      expect(hudRoot?.className).not.toContain('nc-hud--skill-open');
      wrap0.closest = origWrapClosest;
      relicSlot0.closest = origRelicClosest;
      hud.destroy();

      // M7: Settlement formats dynamic fractional resonance accurately and refreshes on nextRunBonusLabel change
      const settle = mountSettlementOverlay(dom.host as unknown as HTMLElement);
      const previewSettleSnap = createPreviewViewModelSource('settlement').getSnapshot();
      settle.update(previewSettleSnap.settlement, previewSettleSnap.codex, true);
      const bonusVal1 = dom.host.findByClass('nc-settlement-metric-val--amber')?.textContent ?? '';
      const expectedPreviewPct = (
        Math.round(
          ((previewSettleSnap.codex.boundSpeciesCount * 10) /
            Math.max(1, CONTENT_PACK.species.length)) *
            10,
        ) / 10
      ).toFixed(1);
      expect(bonusVal1).toContain(`+${expectedPreviewPct}%`);
      settle.update(
        { ...previewSettleSnap.settlement!, nextRunBonusLabel: '开局气血/攻/防 +3.8%' },
        previewSettleSnap.codex,
        true,
      );
      const bonusVal2 = dom.host.findByClass('nc-settlement-metric-val--amber')?.textContent ?? '';
      expect(bonusVal2).toContain('+3.8%');
      settle.destroy();
    } finally {
      dom.restore();
    }

    // M7: All preview party, battle foes, and settlement beasts must reference real CONTENT_PACK species with matching element
    const speciesById = new Map(CONTENT_PACK.species.map((sp) => [sp.id, sp]));
    const previewBattleSnap = createPreviewViewModelSource('battle').getSnapshot();
    for (const u of [...previewBattleSnap.party, ...(previewBattleSnap.battle?.foes ?? [])]) {
      const real = speciesById.get(u.speciesId);
      expect(real, `preview unit ${u.speciesId} must exist in CONTENT_PACK`).toBeDefined();
      expect(u.element).toBe(real?.element);
    }
    const previewSettle = createPreviewViewModelSource('settlement').getSnapshot().settlement!;
    for (const b of previewSettle.newlyBoundBeasts ?? []) {
      const real = speciesById.get(b.speciesId);
      expect(real, `settlement beast ${b.speciesId} must exist in CONTENT_PACK`).toBeDefined();
      expect(b.element).toBe(real?.element);
    }

    // H4: BattleVfxDirector supports layered 'world' (particles/rings behind plates) and 'overlay' (callouts above plates)
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    vfx.trigger(
      { id: 'sh1', kind: 'shield_break', sourceId: 'a1', targetId: 'f2', value: null, effectiveness: null, label: '破盾' },
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'metal' },
    );
    vfx.update(0.1);
    const worldSpy = createTextSpyCanvasCtx();
    const overlaySpy = createTextSpyCanvasCtx();
    (vfx.draw as unknown as (c: CanvasRenderingContext2D, w: number, h: number, layer?: string) => void)(
      worldSpy.ctx,
      VIEWPORT.width,
      VIEWPORT.height,
      'world',
    );
    (vfx.draw as unknown as (c: CanvasRenderingContext2D, w: number, h: number, layer?: string) => void)(
      overlaySpy.ctx,
      VIEWPORT.width,
      VIEWPORT.height,
      'overlay',
    );
    expect(worldSpy.texts.length).toBe(0);
    expect(overlaySpy.texts.length).toBeGreaterThanOrEqual(1);

    // H1/H2/H3 CSS hard invariants
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toContain('.nc-hud--relic-toast-open .nc-coach-strip--explore');
    expect(css).toContain('.nc-hud--explore-coach-open .nc-whisper-bar');
    expect(css).toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*14[0-8]px/);
    expect(css).toMatch(/\.nc-skill-popover\s*\{[^}]*max-height:\s*12[0-8]px/);
  });

  it('reproduces and locks down R8 RedTeam audit findings: callout crown/reticle de-overlap & coalescing, fainted badge suppression, high-contrast corrode/shield seams, staggered clan audio, telemetry priority/+N, single-row party status & 16px coach gutter, creature gradient cache & preview copy', () => {
    // H1: Callouts on foeFront, allyFront, foeBack in BOTH normal & reducedMotion must clear target reticle & creature crowns
    const checkNoCrownOrReticleCollision = (reducedMotion: boolean) => {
      const director = new BattleVfxDirector({ reducedMotion });
      const sampleEvents = [
        { id: 'r8-1', kind: 'echo_discharge' as const, sourceId: 'a1', targetId: 'f1', value: 10, effectiveness: null, label: '回声 10', pos: BATTLE_STAGE_SLOTS.foeFront },
        { id: 'r8-2', kind: 'hit' as const, sourceId: 'a1', targetId: 'f1', value: 16, effectiveness: 'neutral' as const, label: '', pos: BATTLE_STAGE_SLOTS.foeFront },
        { id: 'r8-3', kind: 'corrode_tick' as const, sourceId: null, targetId: 'f1', value: 3, effectiveness: null, label: '蚀 -3', pos: BATTLE_STAGE_SLOTS.foeFront },
        { id: 'r8-4', kind: 'weakness_add' as const, sourceId: 'f1', targetId: 'a1', value: 2, effectiveness: null, label: '弱+2', pos: BATTLE_STAGE_SLOTS.allyFront },
        { id: 'r8-5', kind: 'swap' as const, sourceId: 'a1', targetId: 'a2', value: null, effectiveness: null, label: '换阵', pos: BATTLE_STAGE_SLOTS.allyFront },
        { id: 'r8-6', kind: 'hit' as const, sourceId: 'a1', targetId: 'f2', value: 9, effectiveness: 'disadvantage' as const, label: '', pos: BATTLE_STAGE_SLOTS.foeBack },
        { id: 'r8-7', kind: 'hit' as const, sourceId: 'a1', targetId: 'f2', value: 9, effectiveness: 'disadvantage' as const, label: '', pos: BATTLE_STAGE_SLOTS.foeBack },
        { id: 'r8-8', kind: 'hit' as const, sourceId: 'a1', targetId: 'f2', value: 9, effectiveness: 'disadvantage' as const, label: '', pos: BATTLE_STAGE_SLOTS.foeBack },
      ];
      for (const ev of sampleEvents) {
        director.trigger(
          { id: ev.id, kind: ev.kind, sourceId: ev.sourceId, targetId: ev.targetId, value: ev.value, effectiveness: ev.effectiveness, label: ev.label },
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: ev.pos, element: 'wood' },
        );
      }

      const spy = createTextSpyCanvasCtx();
      // Check at age=0, 60ms, 180ms so both launch & apex stay clear of reticles/crowns
      for (const dtSec of [0, 0.06, 0.12]) {
        if (dtSec > 0) director.update(dtSec);
        spy.clearTexts();
        director.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        // Multi-hit duplicate '9 阻▼' ×3 on foeBack should coalesce (<= 6 total callouts, not 8)
        if (dtSec === 0) {
          expect(spy.texts.length).toBeLessThanOrEqual(6);
        }
        for (const t of spy.texts) {
          const halfW = Math.max(24, Math.ceil(t.text.length * t.fontSize * 0.45));
          const halfH = Math.ceil(t.fontSize * 0.52);
          // Must clear foeFront reticle/crown box [716..844, 246..380]
          const hitsFoeFrontReticle =
            t.x + halfW > 716 && t.x - halfW < 844 && t.y + halfH > 246 && t.y - halfH < 380;
          expect(hitsFoeFrontReticle, `reduced=${reducedMotion} "${t.text}" (${t.x},${t.y}) collided with foeFront reticle/crown`).toBe(false);
          // Must clear allyFront crown box [372..488, 250..374]
          const hitsAllyFrontCrown =
            t.x + halfW > 372 && t.x - halfW < 488 && t.y + halfH > 250 && t.y - halfH < 374;
          expect(hitsAllyFrontCrown, `reduced=${reducedMotion} "${t.text}" (${t.x},${t.y}) collided with allyFront crown`).toBe(false);
          // Must clear foeBack crown/ring box [922..1010, 282..378]
          const hitsFoeBackCrown =
            t.x + halfW > 922 && t.x - halfW < 1010 && t.y + halfH > 282 && t.y - halfH < 378;
          expect(hitsFoeBackCrown, `reduced=${reducedMotion} "${t.text}" (${t.x},${t.y}) collided with foeBack crown`).toBe(false);
          // Must clear wide 4-unit turnOrderRail [rail.x ± 270, y < rail.y + 22]
          const rail = BATTLE_FIXED_ANCHORS.turnOrderRail;
          const hitsWideRail =
            t.x + halfW > rail.x - 270 && t.x - halfW < rail.x + 270 && t.y - halfH < rail.y + 22;
          expect(hitsWideRail, `reduced=${reducedMotion} "${t.text}" (${t.x},${t.y}) collided with wide turnOrderRail`).toBe(false);
        }
      }

      // Calling beginTurnStep() fast-fades prior turn callouts so they expire promptly (< 220ms)
      (director as unknown as { beginTurnStep?: () => void }).beginTurnStep?.();
      expect(typeof (director as unknown as { beginTurnStep?: () => void }).beginTurnStep).toBe('function');
      director.update(0.24);
      spy.clearTexts();
      director.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(spy.texts.length).toBe(0);
    };
    checkNoCrownOrReticleCollision(false);
    checkNoCrownOrReticleCollision(true);

    // H2 + M2 + M3: Fainted party unit strips statuses in liveAdapter & hides combat badges in HUD; back-row corrode tooltip clarifies bench behavior; party slot stays single-row
    const baseRun = createRun(7, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const faintedRun: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        members: baseRun.party.members.map((member, idx) =>
          idx === 2
            ? {
                ...member,
                hp: 0,
                statuses: [
                  { id: 'corrode', stacks: 2, duration: 2 },
                  { id: 'ember', stacks: 2, duration: 2 },
                ],
              }
            : member,
        ),
      },
    };
    const faintedVm = projectRunStateToViewModel(faintedRun, { content: CONTENT_PACK });
    expect(faintedVm.party[2]?.statuses ?? []).toHaveLength(0);

    const dom = installFakeDom();
    try {
      const hud = mountHud(dom.host as unknown as HTMLElement, {});
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(
        {
          ...previewBattle,
          party: [
            {
              ...previewBattle.party[0]!,
              isActive: true,
              weakness: 2,
              statuses: [
                { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
                { id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
                { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
              ],
            },
            {
              ...previewBattle.party[1]!,
              isActive: false,
              row: 'back',
              statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 1, duration: 2, tone: 'corrode' }],
              clanTelemetry: {
                corrodeStacks: 1,
                corrodeDefShred: 1,
                corrodeEotDamage: 2,
                sealStacks: 0,
                sealSlow: 0,
                echoStacks: 0,
                pendingEcho: 0,
                emberStacks: 0,
                emberBonusPct: 0,
              },
            },
            {
              ...previewBattle.party[2]!,
              isActive: false,
              hp: 0,
              shield: 12,
              weakness: 2,
              charge: 4,
              maxCharge: 4,
              statuses: [
                { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
                { id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
              ],
            },
          ],
        },
        { isPreview: false },
      );

      const slots = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-party-slot'));
      // Slot 0 (living active with weakness + 3 statuses): caps visible status pills to 2 + '+1' overflow
      const slot0Pills = slots[0]!.findByClass('nc-status-pills')!;
      expect(slot0Pills.children.map((c) => c.textContent)).toEqual(['蚀2', '烬2', '+1']);

      // Slot 1 (benched back-row ally with corrode): tooltip reflects active 91d4eea EOT damage
      const slot1CorrodeChip = slots[1]!.findByClass('nc-status-badge--corrode')!;
      expect(slot1CorrodeChip.title).toContain('前/后排');

      // Slot 2 (fainted 0/84 · 已退场): shield, weakness, charge, and status pills must ALL be hidden
      expect(slots[2]!.findByClass('nc-shield-text')?.hidden).toBe(true);
      const slot2StatusRow = slots[2]!.findByClass('nc-slot-status-row')!;
      expect(slot2StatusRow.children.length).toBeGreaterThanOrEqual(3);
      for (const child of slot2StatusRow.children) {
        expect(child.hidden).toBe(true);
      }
      hud.destroy();
    } finally {
      dom.restore();
    }

    // M1: NightcodexAudio staggered delaySec lets ember_recoil + hit + echo_discharge play sequentially without throttle drops
    let fakeNowSec = 10.0;
    const makeParam = () => ({
      value: 0,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
      cancelAndHoldAtTime: vi.fn(),
    });
    const fakeCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 44100,
      get currentTime() {
        return fakeNowSec;
      },
      destination: {},
      createGain: () => ({ gain: makeParam(), connect: vi.fn(), disconnect: vi.fn() }),
      createDynamicsCompressor: () => ({
        threshold: makeParam(),
        knee: makeParam(),
        ratio: makeParam(),
        attack: makeParam(),
        release: makeParam(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      createBiquadFilter: () => ({
        type: 'lowpass',
        frequency: makeParam(),
        Q: makeParam(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      }),
      createOscillator: () => ({
        type: 'sine',
        frequency: makeParam(),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      }),
      createBuffer: (_c: number, len: number, sr: number) => ({
        duration: len / sr,
        getChannelData: () => new Float32Array(len),
      }),
      createBufferSource: () => ({
        buffer: null,
        loop: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      }),
      close: vi.fn(),
    };
    const audio = new NightcodexAudio({ createContext: () => fakeCtx as unknown as AudioContext });
    expect(audio.unlock()).toBe(true);
    expect(audio.playBattleEvent({ kind: 'ember_recoil', effectiveness: null, value: 4 }, 'fire', 0)).toBe(true);
    expect(audio.playBattleEvent({ kind: 'hit', effectiveness: 'neutral', value: 12 }, 'fire', 0.055)).toBe(true);
    expect(audio.playBattleEvent({ kind: 'echo_discharge', effectiveness: null, value: 10 }, 'metal', 0.11)).toBe(true);
    audio.dispose();

    // M4: drawCreature caches CanvasGradient instances per context across repeated frames and clears on disposeCreatureCaches()
    disposeCreatureCaches();
    let linearGradCount = 0;
    let radialGradCount = 0;
    const gradSpyCtx = {
      ...createTextSpyCanvasCtx().ctx,
      createLinearGradient() {
        linearGradCount += 1;
        return { addColorStop() {} };
      },
      createRadialGradient() {
        radialGradCount += 1;
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D;
    const spec = { speciesId: 'ember_candle', clan: 'ember' as const, element: 'fire' as const, facing: 'right' as const };
    drawCreature(gradSpyCtx, spec, 100, 100, 128, 0.25);
    const frame1Grads = linearGradCount + radialGradCount;
    expect(frame1Grads).toBeGreaterThan(0);
    drawCreature(gradSpyCtx, spec, 100, 100, 128, 0.5);
    expect(linearGradCount + radialGradCount).toBe(frame1Grads);
    disposeCreatureCaches();

    // H3 + M2 + M3 + M4 + L1 source/CSS/preview contract checks
    const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    // H3: corrode preview uses hpCorrodeLoss = Math.max(0, pendingCorrodeDot - safeShield) with high-contrast inkDeep backing + jadeBright hazard ticks & 1px HP/shield seam
    expect(sceneSrc).toContain('pendingCorrodeDot - safeShield');
    expect(sceneSrc).toContain('PALETTE.jadeBright');
    // M2: drawUnitClanTelemetryRibbon prioritizes ember offense threat & shows +N overflow badge when >2 cues
    expect(sceneSrc).toMatch(/drawUnitClanTelemetryRibbon[\s\S]*?\+\$\{/);
    // M4: renderBattleStage avoids per-frame backAllies/frontAllies .filter() chains
    expect(sceneSrc).not.toContain('allies.filter((u) => !u.isFront)');

    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    // M3: >= 16px gutter between bindingBar and battle coach strip, bounded party status height
    expect(css).toMatch(/\.nc-coach-strip--battle\s*\{[^}]*calc\(100%\s*-\s*816px\)/);
    expect(css).toMatch(/\.nc-slot-status-row\s*\{[^}]*max-height:\s*44px/);
    // L1: Codex grid >= 154px columns & compact footer pills
    expect(css).toMatch(/\.nc-codex-grid\s*\{[^}]*minmax\(154px,\s*1fr\)/);

    // L1: Preview adapter avoids duplicate floor prefix & duplicate '开局气血/攻/防' settlement prefix
    const prevBattle = createPreviewViewModelSource('battle').getSnapshot();
    const prevSettle = createPreviewViewModelSource('settlement').getSnapshot();
    expect(prevBattle.dungeon.floorTitle).not.toMatch(/^第\s*\d+\s*层/);
    expect(prevSettle.dungeon.floorTitle).not.toMatch(/^第\s*\d+\s*层/);
    expect(prevSettle.settlement?.nextRunBonusLabel).toMatch(/^\+\d+\.\d%$/);
  });

  it('reproduces and locks down smooth held-key movement, roamer glide, staggered battle exchange + faint fade-out, and R9 RedTeam audit findings', () => {
    // 1. Continuous linear step-glide helper mode for held-key constant velocity
    const midLinear = (interpolateStepGlide as unknown as (
      a: { x: number; y: number },
      b: { x: number; y: number },
      e: number,
      d: number,
      r: boolean,
      mode?: 'ease' | 'linear',
    ) => { x: number; y: number })({ x: 0, y: 0 }, { x: 1, y: 0 }, 0.07, 0.14, false, 'linear');
    expect(midLinear.x).toBeCloseTo(0.5, 4);

    // 2. BattleVfxDirector staggered turn-exchange beats (delayMs) + unit_fainted collapse/fade-out + R9-H2 ally ribbon & allyBack[0] exclusion
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    // Beat 0: ally attacks foe at t=0; Beat 1: foe counter-attacks ally at delayMs=200 (must NOT cancel ally lunge at t=60ms!)
    vfx.trigger(
      { id: 'ex-1', kind: 'hit', sourceId: 'ally_0', targetId: 'foe_0', value: 18, effectiveness: 'neutral', label: '' },
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'metal' },
    );
    (vfx.trigger as unknown as (e: unknown, c: unknown) => void)(
      { id: 'ex-2', kind: 'hit', sourceId: 'foe_0', targetId: 'ally_0', value: 14, effectiveness: 'neutral', label: '' },
      { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'earth', delayMs: 200 },
    );
    vfx.update(0.06);
    // At t=60ms (during beat 0, before beat 1 starts), ally_0 is actively lunging RIGHT (+offsetX > 15) without counter-recoil cancellation
    const allyAt60 = vfx.getUnitTransform('ally_0');
    expect(allyAt60.offsetX).toBeGreaterThan(15);

    // Trigger unit_fainted collapse & fade-out on foe_0
    expect(typeof (vfx as unknown as { triggerUnitDefeat?: unknown }).triggerUnitDefeat).toBe('function');
    (vfx as unknown as { triggerUnitDefeat: (id: string, pos: { x: number; y: number }, delayMs?: number) => void })
      .triggerUnitDefeat('foe_0', BATTLE_STAGE_SLOTS.foeFront, 0);
    vfx.update(0.24);
    const foeFaintMid = vfx.getUnitTransform('foe_0') as ReturnType<BattleVfxDirector['getUnitTransform']> & { isFainting?: boolean };
    expect(foeFaintMid.isFainting).toBe(true);
    expect(foeFaintMid.offsetY).toBeGreaterThan(2);
    expect(foeFaintMid.alpha).toBeLessThan(0.92);

    // R9-H2: Callouts on allyFront & allyBack[0] must NEVER collide with ally telemetry ribbon (270..590, 390..422), bindingBar (y>=422), or allyBack[0] (148..244, 174..274)
    const ribbonDir = new BattleVfxDirector({ reducedMotion: false });
    for (let i = 0; i < 6; i += 1) {
      ribbonDir.trigger(
        { id: `rh2-${i}`, kind: i % 2 === 0 ? 'echo_discharge' : 'weakness_add', sourceId: 'f0', targetId: i < 3 ? 'a0' : 'a1', value: 6 + i, effectiveness: null, label: i % 2 === 0 ? `回声 ${6 + i}` : `印 +${i + 1}` },
        { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: i < 3 ? BATTLE_STAGE_SLOTS.allyFront : BATTLE_STAGE_SLOTS.allyBackSlots[0], element: 'water' },
      );
    }
    const rSpy = createTextSpyCanvasCtx();
    for (const dt of [0, 0.08, 0.16]) {
      if (dt > 0) ribbonDir.update(dt);
      rSpy.clearTexts();
      ribbonDir.draw(rSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      for (const t of rSpy.texts) {
        const halfW = Math.max(24, Math.ceil(t.text.length * t.fontSize * 0.45));
        const halfH = Math.ceil(t.fontSize * 0.52);
        const hitsAllyRibbon = t.x + halfW > 270 && t.x - halfW < 590 && t.y + halfH > 390 && t.y - halfH < 424;
        expect(hitsAllyRibbon, `"${t.text}" (${t.x},${t.y}) hit allyFront clan telemetry ribbon`).toBe(false);
        const hitsBindingBar = t.x - halfW < 790 && t.y + halfH > 424;
        expect(hitsBindingBar, `"${t.text}" (${t.x},${t.y}) hit bindingBar`).toBe(false);
        const hitsAllyBack0 = t.x + halfW > 148 && t.x - halfW < 244 && t.y + halfH > 174 && t.y - halfH < 274;
        expect(hitsAllyBack0, `"${t.text}" (${t.x},${t.y}) hit allyBack[0] sprite`).toBe(false);
      }
    }

    // 3. R9-H3: shield_broken whisper distinguishes ally vs enemy shield breaks
    const runWithShieldBreak = createRun(3, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
      rollStarterAffixes: true,
    });
    const allyUid = runWithShieldBreak.party.members[0]!.uid;
    const allyBreakState: RunState = {
      ...runWithShieldBreak,
      lastEvents: [{ type: 'shield_broken', targetUid: allyUid }],
    };
    const allyBreakVm = projectRunStateToViewModel(allyBreakState, { content: CONTENT_PACK });
    expect(allyBreakVm.latestEventLine ?? '').toContain('我方');
    expect(allyBreakVm.latestEventLine ?? '').not.toContain('敌兽破绽大开');

    // 4. R9-H1 & R9-H4 & R9-M4: Bench corrode tooltip reflects 91d4eea active bench EOT; party slot renders rolled affix chips; 3/3 pact tooltip warns bench replacement
    const dom = installFakeDom();
    try {
      const hud = mountHud(dom.host as unknown as HTMLElement, {
        onUseSkill: vi.fn(),
        onAttemptPact: vi.fn(),
        onCycleTarget: vi.fn(),
      });
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(
        {
          ...previewBattle,
          party: [
            {
              ...previewBattle.party[0]!,
              affixes: [
                { id: 'afx_bark', name: '厚皮', summary: '气血上限 +16', polarity: 'positive' },
                { id: 'afx_iron', name: '沉铁', summary: '防+2 速-5', polarity: 'tradeoff' },
              ],
            },
            {
              ...previewBattle.party[1]!,
              isActive: false,
              row: 'back',
              statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' }],
              clanTelemetry: {
                corrodeStacks: 2, corrodeDefShred: 2, corrodeEotDamage: 4,
                sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0, emberStacks: 0, emberBonusPct: 0,
              },
            },
            previewBattle.party[2]!,
          ],
        },
        { isPreview: false },
      );
      const slots = dom.host.findAll((el) => el.className.split(/\s+/).includes('nc-party-slot'));
      // R9-H4: Affix short chip visible on slot 0 with full tooltip
      const affixChips = slots[0]!.findAll((el) => el.className.includes('nc-affix-chip'));
      expect(affixChips.length).toBeGreaterThanOrEqual(1);
      expect(affixChips[0]?.textContent).toContain('厚皮');
      expect(affixChips[0]?.title).toContain('气血上限');

      // R9-H1: Back-row ally corrode tooltip reflects 91d4eea (active on both front & back rows, NOT '后排暂不扣血')
      const backCorrodeChip = slots[1]!.findByClass('nc-status-badge--corrode')!;
      expect(backCorrodeChip.title).not.toContain('后排暂不扣血');
      expect(backCorrodeChip.title).toContain('前/后排');

      // R9-M4: At 3/3 full party, [P] pact button tooltip mentions bench replacement
      const pactBtn = dom.host.findAll((el) => el.tagName === 'BUTTON').find((b) => b.textContent.startsWith('[P]'));
      expect(pactBtn?.title ?? '').toContain('替换');
      hud.destroy();
    } finally {
      dom.restore();
    }

    // 5. R9-H5: NightcodexAudio staggered delaySec must NOT bypass throttle or overwrite lastCueTime backwards on subsequent delay=0 call
    let fakeNowSec = 20.0;
    const makeParam = () => ({
      value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn(), cancelAndHoldAtTime: vi.fn(),
    });
    const fakeCtx = {
      state: 'running' as AudioContextState, sampleRate: 44100,
      get currentTime() { return fakeNowSec; },
      destination: {},
      createGain: () => ({ gain: makeParam(), connect: vi.fn(), disconnect: vi.fn() }),
      createDynamicsCompressor: () => ({
        threshold: makeParam(), knee: makeParam(), ratio: makeParam(), attack: makeParam(), release: makeParam(),
        connect: vi.fn(), disconnect: vi.fn(),
      }),
      createBiquadFilter: () => ({ type: 'lowpass', frequency: makeParam(), Q: makeParam(), connect: vi.fn(), disconnect: vi.fn() }),
      createOscillator: () => ({ type: 'sine', frequency: makeParam(), connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }),
      createBuffer: (_c: number, len: number, sr: number) => ({ duration: len / sr, getChannelData: () => new Float32Array(len) }),
      createBufferSource: () => ({ buffer: null, loop: false, connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null }),
      close: vi.fn(),
    };
    const audio = new NightcodexAudio({ createContext: () => fakeCtx as unknown as AudioContext });
    expect(audio.unlock()).toBe(true);
    expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(true);
    expect(audio.playCue('hit-light', { delaySec: 0.055 })).toBe(true);
    // 20ms later (within future scheduled window), a delaySec=0 call must be THROTTLED (not bypassed by nowCtx < prev.ctxTimeSec)
    fakeNowSec += 0.02;
    expect(audio.playCue('hit-light', { delaySec: 0 })).toBe(false);
    audio.dispose();

    // 6. R9-M1: Animated Seal & Ember bob/lift must NOT churn gradient cache across animation timeSec
    disposeCreatureCaches();
    let gradCalls = 0;
    const gSpyCtx = {
      ...createTextSpyCanvasCtx().ctx,
      createLinearGradient() { gradCalls += 1; return { addColorStop() {} }; },
      createRadialGradient() { gradCalls += 1; return { addColorStop() {} }; },
    } as unknown as CanvasRenderingContext2D;
    const sealSpec = { speciesId: 'seal_stele', clan: 'seal' as const, element: 'earth' as const, facing: 'left' as const };
    const emberSpec = { speciesId: 'ember_candle', clan: 'ember' as const, element: 'fire' as const, facing: 'right' as const };
    drawCreature(gSpyCtx, sealSpec, 100, 100, 128, 0.0);
    drawCreature(gSpyCtx, emberSpec, 100, 100, 128, 0.0);
    const afterFrame0 = gradCalls;
    for (let k = 1; k <= 12; k += 1) {
      drawCreature(gSpyCtx, sealSpec, 100, 100, 128, k * 0.13);
      drawCreature(gSpyCtx, emberSpec, 100, 100, 128, k * 0.13);
    }
    expect(gradCalls).toBe(afterFrame0);
    disposeCreatureCaches();

    // 7. ExploreScene held-key movement, roamer glide (captured linear mode), beat-aligned defeat fade, victory outro faint zeroing, legacy 48 self-heal & CSS invariants
    const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    expect(sceneSrc).toContain('heldMoveDirs');
    expect(sceneSrc).toContain('encounterGlides');
    expect(sceneSrc).toContain("glide.linear ? 'linear' : 'ease'");
    expect(sceneSrc).toContain('Math.min(420, killerBeat * 200) + 35');
    expect(sceneSrc).toContain('handleKeyUp');
    expect(sceneSrc).toContain('triggerUnitDefeat');
    expect(sceneSrc).toContain('faintedUids.has(u.instanceId) ? { ...u, hp: 0, shield: 0 } : u');
    expect(sceneSrc).not.toContain('Math.max(state.codex.totalSpeciesCount, CONTENT_PACK.species.length)');

    // Offscreen null-ctx fallback in tiles.ts must NOT apply +pad offset to main ctx
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    expect(tilesSrc).toContain('const hasOffscreen = staticCanvas !== null && staticCtx !== null;');
    expect(tilesSrc).toContain('const drawOriginX = hasOffscreen ? cacheOriginX + pad : originX;');

    // Coalesced callout widening re-checks exclusion zones
    const coalVfx = new BattleVfxDirector({ reducedMotion: false });
    const coalSpy = createTextSpyCanvasCtx();
    for (let n = 0; n < 3; n += 1) {
      coalVfx.trigger(
        { id: `coal-${n}`, kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 9, effectiveness: 'disadvantage', label: '9 阻▼' },
        { sourcePos: BATTLE_STAGE_SLOTS.foeFront, targetPos: BATTLE_STAGE_SLOTS.allyFront, element: 'metal' },
      );
    }
    coalVfx.update(0.05);
    coalVfx.draw(coalSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const coalesced = coalSpy.texts.find((t) => t.text.includes('×3'));
    expect(coalesced, 'expected coalesced ×3 callout').toBeDefined();
    expect(coalesced!.y, 'coalesced ×3 must stay above .nc-binding-bar & ally telemetry ribbon').toBeLessThan(390);

    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-codex-card--seen\.nc-codex-card--selected\s+\.nc-codex-card-stage\s*\{[^}]*border-color:\s*var\(--nc-amber-bright\)/);
    expect(css).toContain('.nc-affix-chip');
    expect(css).toContain('.nc-affix-chip--more');
    expect(css).toContain('@media (max-height: 780px)');
  });

  it('Tactile dungeon bump/shrine helpers & Codex keyboard arrow/Home/End navigation work cleanly', () => {
    // 1. Wall-bump spring offset produces directional impulse mid-window and zero at boundaries / reducedMotion
    const midRight = computeWallBumpOffset(1, 0, 0.055, 0.115, false, 6);
    expect(midRight.x).toBeGreaterThan(4);
    expect(midRight.y).toBe(0);
    const midUp = computeWallBumpOffset(0, -1, 0.055, 0.115, false, 6);
    expect(midUp.y).toBeLessThan(-4);
    expect(computeWallBumpOffset(1, 0, 0.055, 0.115, true, 6)).toEqual({ x: 0, y: 0 });
    expect(computeWallBumpOffset(1, 0, 0.12, 0.115, false, 6)).toEqual({ x: 0, y: 0 });
    expect(computeWallBumpOffset(1, 0, 0, 0.115, false, 6)).toEqual({ x: 0, y: 0 });

    // 2. ExploreScene hooks move_blocked -> playerWallBump & shrine_claimed -> shrineBurst cleanly
    const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    expect(sceneSrc).toContain("ev.type === 'move_blocked'");
    expect(sceneSrc).toContain("ev.type === 'shrine_claimed'");
    expect(sceneSrc).toContain('computeWallBumpOffset');
    expect(sceneSrc).toContain('this.shrineBurst = null');

    // 3. Codex modal keyboard navigation (ArrowRight, ArrowLeft, End, Home) updates selected beast & ignores Alt+Arrow
    const dom = installFakeDom();
    const winKeyListeners: Array<(e: KeyboardEvent) => void> = [];
    const origWinAdd = (globalThis as { window?: { addEventListener?: unknown } }).window?.addEventListener;
    const origWinRemove = (globalThis as { window?: { removeEventListener?: unknown } }).window?.removeEventListener;
    (globalThis as unknown as { window: Record<string, unknown> }).window.addEventListener = (
      type: string,
      fn: (e: KeyboardEvent) => void,
    ) => {
      if (type === 'keydown') winKeyListeners.push(fn);
    };
    (globalThis as unknown as { window: Record<string, unknown> }).window.removeEventListener = () => {};
    try {
      const sounds: string[] = [];
      const codexCtrl = mountCodexModal(dom.host as unknown as HTMLElement, undefined, {
        onUiSound: (v) => sounds.push(v),
        persistSkipState: false,
      });
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      codexCtrl.open(snap.codex);

      const getSelectedName = () => dom.host.findByClass('nc-detail-name')?.textContent ?? '';
      const initialName = getSelectedName();
      expect(initialName.length).toBeGreaterThan(0);

      const fireKey = (key: string, mods: { altKey?: boolean; ctrlKey?: boolean } = {}) => {
        let prevented = false;
        const ev = {
          key,
          altKey: mods.altKey === true,
          ctrlKey: mods.ctrlKey === true,
          metaKey: false,
          shiftKey: false,
          preventDefault() { prevented = true; },
          stopPropagation() {},
        } as unknown as KeyboardEvent;
        for (const fn of winKeyListeners) fn(ev);
        return prevented;
      };

      // Alt+ArrowRight must NOT be hijacked (browser shortcut preserved)
      expect(fireKey('ArrowRight', { altKey: true })).toBe(false);
      expect(getSelectedName()).toBe(initialName);

      // ArrowRight advances selection to the 2nd species card
      expect(fireKey('ArrowRight')).toBe(true);
      const secondName = getSelectedName();
      expect(secondName).not.toBe(initialName);
      expect(sounds).toContain('focus');

      // ArrowLeft steps cleanly back to the 1st species card
      expect(fireKey('ArrowLeft')).toBe(true);
      expect(getSelectedName()).toBe(initialName);

      // End jumps to the final entry, Home jumps back to the first
      expect(fireKey('End')).toBe(true);
      const lastName = getSelectedName();
      expect(lastName).not.toBe(initialName);
      expect(fireKey('Home')).toBe(true);
      expect(getSelectedName()).toBe(initialName);

      codexCtrl.destroy();
    } finally {
      (globalThis as unknown as { window: Record<string, unknown> }).window.addEventListener = origWinAdd;
      (globalThis as unknown as { window: Record<string, unknown> }).window.removeEventListener = origWinRemove;
      dom.restore();
    }
  });

  it('Back-row foe mini-plate renders X-P2-1 bondStatusBadge with met/unmet colors, deduplicates min_weakness & preserves overflow cap', () => {
    // 1. Unmet advantage_hits badge renders first in PALETTE.amberPrimary alongside weakness + status
    const unmetTokens = buildBackFoeMiniTokens({
      weakness: 1,
      bondStatusBadge: { label: '克1/2', met: false },
      statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' }],
    });
    expect(unmetTokens).toEqual([
      { text: '克1/2', color: PALETTE.amberPrimary },
      { text: '弱1', color: PALETTE.weaknessViolet },
      { text: '蚀2', color: PALETTE.clanCorrode },
    ]);

    // 2. Met shield_broken badge renders in PALETTE.allyTeal
    const metTokens = buildBackFoeMiniTokens({
      weakness: 0,
      bondStatusBadge: { label: '破盾✓', met: true },
      statuses: [],
    });
    expect(metTokens).toEqual([{ text: '破盾✓', color: PALETTE.allyTeal }]);

    // 3. min_weakness badge suppresses redundant standalone 弱N token
    const weakTokens = buildBackFoeMiniTokens({
      weakness: 2,
      bondStatusBadge: { label: '弱2/2✓', met: true },
      statuses: [{ id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' }],
    });
    expect(weakTokens).toEqual([
      { text: '弱2/2✓', color: PALETTE.allyTeal },
      { text: '印3↓', color: PALETTE.amberBright },
    ]);

    // 4. >3 tokens preserves bond badge first and clamps overflow into +N
    const overflowTokens = buildBackFoeMiniTokens({
      weakness: 2,
      bondStatusBadge: { label: '待破盾', met: false },
      statuses: [
        { id: 'corrode', shortLabel: '蚀', stacks: 1, duration: 2, tone: 'corrode' },
        { id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
      ],
    });
    expect(overflowTokens).toEqual([
      { text: '待破盾', color: PALETTE.amberPrimary },
      { text: '弱2', color: PALETTE.weaknessViolet },
      { text: '+2', color: PALETTE.textSecondary },
    ]);

    // 5. ExploreScene calls buildBackFoeMiniTokens and styles.css keeps flex-wrap + max-height: 44px with non-shrinking badges
    const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    expect(sceneSrc).toContain('buildBackFoeMiniTokens(foe)');
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-slot-status-row\s*\{[^}]*align-content:\s*flex-start/);
    expect(css).toMatch(/\.nc-slot-status-row\s*>\s*\.nc-status-badge\s*\{[^}]*flex-shrink:\s*0/);
  });

  it('R10 & Prewarm guards: Phaser.CANVAS, creature prewarm, +N token fit, beat audio delay, faint pose, contextmenu & reducedMotion wall-bump', () => {
    // 1. fitBackFoeMiniTokens reserves +N when pixel width overflows (never silently drops tokens)
    const tokens = [
      { text: '血100%/50%', color: PALETTE.amberPrimary },
      { text: '余响12', color: PALETTE.clanEcho },
      { text: '易伤2', color: PALETTE.dangerCoral },
    ];
    const fitted = fitBackFoeMiniTokens(tokens, [76, 44, 40], 160, 8, 22);
    expect(fitted.map((t) => t.text)).toEqual(['血100%/50%', '余响12', '+1']);
    const fittedTight = fitBackFoeMiniTokens(tokens, [76, 44, 40], 148, 8, 22);
    expect(fittedTight.map((t) => t.text)).toEqual(['血100%/50%', '+2']);
    // When everything fits, returns unchanged
    const allFit = fitBackFoeMiniTokens(tokens, [60, 36, 36], 162, 8, 22);
    expect(allFit.map((t) => t.text)).toEqual(['血100%/50%', '余响12', '易伤2']);

    // 2. computeBattleAudioDelaySec aligns heavy/crit/shield-break/heal with motionDelayMs & micro-staggers intra-beat hit-light
    expect(computeBattleAudioDelaySec(0, 'hit-heavy', 0)).toBeUndefined();
    expect(computeBattleAudioDelaySec(200, 'hit-heavy', 0)).toBeCloseTo(0.2, 5);
    expect(computeBattleAudioDelaySec(400, 'shield-break', 0)).toBeCloseTo(0.4, 5);
    expect(computeBattleAudioDelaySec(200, 'hit-light', 1)).toBeCloseTo(0.255, 5);

    // 3. Fainted resting pose matches terminal defeat_fade collapse pose
    expect(FAINTED_RESTING_POSE).toEqual({
      offsetY: 27,
      scaleX: 0.86,
      scaleY: 0.68,
      alpha: 0.22,
    });

    // 4. prewarmCreatureRenderer handles non-DOM gracefully and warms genomes+gradients when canvas is present
    expect(prewarmCreatureRenderer([{ speciesId: 'echo_eaves', clan: 'echo', element: 'metal' }], [42, 128])).toBe(0);

    // 5. Phaser.CANVAS eliminates WebGL texImage2D full-frame upload stalls
    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/index.ts'), 'utf8');
    expect(indexSrc).toContain('type: Phaser.CANVAS');

    // 6. ExploreScene prewarm + R10 audit invariants
    const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');
    expect(sceneSrc).toContain('this.prewarmFloorAssets()');
    expect(sceneSrc).toMatch(/this\.audio(?:\?)?\.prewarm(?:\?\.)?\(\)/);
    expect(sceneSrc).toContain('battleSpotlightCanvas');
    expect(sceneSrc).toContain('gpuWarmupCanvas');
    expect(sceneSrc).toContain("window.addEventListener('contextmenu', this.handleWindowBlur)");
    expect(sceneSrc).toContain("window.removeEventListener('contextmenu', this.handleWindowBlur)");
    expect(sceneSrc).toContain('boundOutroUnitIds');
    expect(sceneSrc).toContain('FAINTED_RESTING_POSE');
    expect(sceneSrc).toContain('primaryFoe.hp > 0');
    expect(sceneSrc).toContain('this.reducedMotion,');
    expect(sceneSrc).toContain('fitBackFoeMiniTokens(');
  });

  it('R11 ExploreScene fixes: dead primary foe plateH fits 已退场 strip, vfx.clear(true) on teardown, interrupted outro clears boundOutroUnitIds & floor descent resets railSpriteCache + echo_eave ID', () => {
    const sceneSrc = fs.readFileSync(path.resolve(__dirname, '../src/scenes/ExploreScene.ts'), 'utf8');

    // P1-1: dead primary foe (safeHp <= 0) keeps full plateAnchor.height so 已退场 row (plateY+70..88) stays inside plate frame
    expect(sceneSrc).toContain('const plateH = intent !== null || safeHp <= 0 ? plateAnchor.height : 74;');

    // P2-1: teardown releases prewarmed bossVignetteCache via this.vfx.clear(true)
    expect(sceneSrc).toContain('this.vfx.clear(true);');

    // P2-2: dispatch() interrupting an active battle outro also clears boundOutroUnitIds
    const dispatchStart = sceneSrc.indexOf('private dispatch(');
    const dispatchSnippet = sceneSrc.slice(dispatchStart, dispatchStart + 500);
    expect(dispatchSnippet).toContain('this.boundOutroUnitIds.clear();');

    // P2-4: floor descent/restart clears railSpriteCache before prewarmFloorAssets and uses real species ID echo_eave (not echo_eaves)
    const descendStart = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
    const descendSnippet = sceneSrc.slice(descendStart, descendStart + 1400);
    expect(descendSnippet).toContain('this.railSpriteCache.clear();');
    expect(sceneSrc).not.toContain("'echo_eaves'");
    expect(sceneSrc).toContain("'echo_eave'");
  });
});
