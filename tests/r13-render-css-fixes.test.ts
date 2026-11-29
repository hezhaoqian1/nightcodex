import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BattleEntranceDirector } from '../src/render/battleEntrance';
import { BATTLE_FIXED_ANCHORS, BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import type { ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { resolveExploreOnboardingHint } from '../src/scenes/sceneHelpers';
import { createRun, step, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventKind, BattleEventView } from '../src/ui/viewModel';

// =============================================================================
// CSS & WCAG 2.1 AA / Protanopia Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractRuleBlock(css: string, selector: string): string {
  const re = new RegExp(`(?:^|\\n)\\s*${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`, 'm');
  const match = re.exec(css);
  return match?.[1] ?? '';
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS variable ${varName} to resolve to 6-digit hex`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function compositeRgba(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/** Vienot 1999 linear-sRGB Protanopia simulation matrix (standard CVD accessibility audit). */
function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  const pr = 0.152286 * rl + 1.052583 * gl - 0.204868 * bl;
  const pg = 0.114503 * rl + 0.786281 * gl + 0.099216 * bl;
  const pb = -0.003882 * rl - 0.048116 * gl + 1.051998 * bl;
  return [delinearizeChannel(pr), delinearizeChannel(pg), delinearizeChannel(pb)];
}

// =============================================================================
// Recording Canvas2D Spy (tracks text positions + gradient allocations + invariants)
// =============================================================================

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fontSize: number;
}

interface SpyCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly linearGradientCalls: () => number;
  readonly radialGradientCalls: () => number;
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
  readonly minSaveDepth: () => number;
  readonly clearTexts: () => void;
  readonly resetGradientCounts: () => void;
}

function createSpyCanvas(): SpyCanvas {
  const texts: RecordedText[] = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];
  let linearGradients = 0;
  let radialGradients = 0;
  let depth = 0;
  let minDepth = 0;

  let currentFont = '700 14px monospace';
  let currentAlpha = 1;
  let currentLineWidth = 1;
  let tx = 0;
  let ty = 0;
  const stack: Array<{ font: string; alpha: number; lineWidth: number; tx: number; ty: number }> = [];

  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      const v = vals[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push(`${label}[${i}]=${String(v)}`);
      }
    }
  };

  const makeGradient = (kind: 'linear' | 'radial', coords: readonly number[]): CanvasGradient => {
    checkFinite(`${kind}Gradient`, coords);
    if (kind === 'radial') {
      radialGradients += 1;
      if ((coords[2] ?? 0) < 0 || (coords[5] ?? 0) < 0) {
        domainViolations.push(`radialGradient negative radius: ${coords.join(',')}`);
      }
    } else {
      linearGradients += 1;
    }
    return {
      addColorStop(offset: number, color: string) {
        checkFinite('addColorStop', [offset]);
        if (offset < 0 || offset > 1) {
          domainViolations.push(`addColorStop out of [0,1]: ${offset}`);
        }
        const compact = color.trim().toLowerCase().replace(/\s+/g, '');
        if (compact === '#fff' || compact === '#ffffff' || compact.startsWith('rgba(255,255,255,')) {
          domainViolations.push(`pure white gradient stop: ${color}`);
        }
      },
    } as unknown as CanvasGradient;
  };

  const ctx = {
    fillStyle: '#000000' as string | CanvasGradient,
    strokeStyle: '#000000' as string | CanvasGradient,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) {
        domainViolations.push(`globalAlpha out of [0,1]: ${v}`);
      }
      currentAlpha = v;
    },
    get lineWidth() {
      return currentLineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) {
        domainViolations.push(`lineWidth non-positive: ${v}`);
      }
      currentLineWidth = v;
    },
    save() {
      depth += 1;
      stack.push({ font: currentFont, alpha: currentAlpha, lineWidth: currentLineWidth, tx, ty });
    },
    restore() {
      depth -= 1;
      if (depth < minDepth) minDepth = depth;
      const prev = stack.pop();
      if (prev) {
        currentFont = prev.font;
        currentAlpha = prev.alpha;
        currentLineWidth = prev.lineWidth;
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    translate(dx: number, dy: number) {
      checkFinite('translate', [dx, dy]);
      tx += dx;
      ty += dy;
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
    },
    setTransform() {
      tx = 0;
      ty = 0;
    },
    setLineDash() {},
    clearRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
    },
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      checkFinite('arc', [x, y, r, start, end]);
      if (r < 0) domainViolations.push(`arc negative radius: ${r}`);
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      checkFinite('ellipse', [x, y, rx, ry]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse negative radius: ${rx},${ry}`);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
    },
    clip() {},
    fill() {},
    stroke() {},
    strokeText(text: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      void text;
    },
    fillText(text: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      const m = /(\d+(?:\.\d+)?)px/i.exec(currentFont);
      const fontSize = m?.[1] ? Number(m[1]) : 14;
      texts.push({ text, x: tx + x, y: ty + y, fontSize });
    },
    measureText(text: string) {
      const m = /(\d+(?:\.\d+)?)px/i.exec(currentFont);
      const px = m?.[1] ? Number(m[1]) : 14;
      return { width: text.length * px * 0.65 };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      return makeGradient('linear', [x0, y0, x1, y1]);
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      return makeGradient('radial', [x0, y0, r0, x1, y1, r1]);
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
    linearGradientCalls: () => linearGradients,
    radialGradientCalls: () => radialGradients,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
    minSaveDepth: () => minDepth,
    clearTexts: () => {
      texts.length = 0;
    },
    resetGradientCounts: () => {
      linearGradients = 0;
      radialGradients = 0;
    },
  };
}

function walkIntoFirstBattle(
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(20261128, {
    starterParty,
    content: CONTENT_PACK,
  });
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (let steps = 0; steps < 60 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const startKey = `${playerPos.x},${playerPos.y}`;
    const visited = new Set<string>([startKey]);
    const queue: Array<{ x: number; y: number; firstDir: 'up' | 'down' | 'left' | 'right' | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: 'up' | 'down' | 'left' | 'right' | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of dirs) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key)) continue;
        if (tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  expect(state.phase).toBe('battle');
  expect(state.battle).not.toBeNull();
  return state;
}

function makeEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_2',
    value: overrides.value !== undefined ? overrides.value : 24,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

// =============================================================================
// R13 Render, CSS A11y & SceneHelper Fixes
// =============================================================================

describe('R13 Render, CSS A11y & SceneHelper Fixes', () => {
  it('R13 P1-1: scopes .nc-sanctuary-backdrop in all three shared blocks, restores amber :focus-visible ring without outline: none, and upgrades shrine/sanctuary upside & badge borders to --nc-ally-teal (>= 3.0:1 normal & Protanopia)', () => {
    const css = readStylesCss();

    // 1. All three shared scoping blocks at styles.css:84-115 include .nc-sanctuary-backdrop
    const boxSizingBlock = /([^{}]*\.nc-hud\s*,[^{}]*)\{\s*box-sizing:\s*border-box;\s*\}/.exec(css);
    expect(boxSizingBlock, 'Expected shared box-sizing block').not.toBeNull();
    expect(boxSizingBlock![1]).toContain('.nc-sanctuary-backdrop,');
    expect(boxSizingBlock![1]).toContain('.nc-sanctuary-backdrop *');

    const hiddenBlock = /([^{}]*\.nc-hud\s+\[hidden\][^{}]*)\{\s*display:\s*none\s*!important;\s*\}/.exec(css);
    expect(hiddenBlock, 'Expected shared [hidden] block').not.toBeNull();
    expect(hiddenBlock![1]).toContain('.nc-sanctuary-backdrop [hidden]');

    const baseTypeBlock =
      /([^{}]*\.nc-hud\s*,[^{}]*)\{[^}]*font-family:\s*var\(--nc-font-sans\);[^}]*line-height:\s*1\.4;[^}]*color:\s*var\(--nc-text-primary\);[^}]*\}/.exec(
        css,
      );
    expect(baseTypeBlock, 'Expected shared base typography block').not.toBeNull();
    expect(baseTypeBlock![1]).toContain('.nc-sanctuary-backdrop');

    // 2. Shared high-contrast amber :focus-visible block includes .nc-sanctuary-card:focus-visible
    const sharedFocusBlock =
      /([^{}]*\.nc-btn:focus-visible[^{}]*)\{([^}]*outline:\s*2px\s+solid\s+var\(--nc-amber-bright\)[^}]*outline-offset:\s*2px[^}]*)\}/.exec(
        css,
      );
    expect(sharedFocusBlock, 'Expected shared :focus-visible amber ring block').not.toBeNull();
    expect(sharedFocusBlock![1]).toContain('.nc-sanctuary-card:focus-visible');

    // .nc-sanctuary-card:hover / :focus-visible must NOT suppress keyboard focus ring with outline: none
    const sanctuaryCardFocusBlock = extractRuleBlock(
      css,
      '.nc-sanctuary-card:hover,\n.nc-sanctuary-card:focus-visible',
    );
    expect(sanctuaryCardFocusBlock.length).toBeGreaterThan(0);
    expect(sanctuaryCardFocusBlock).not.toMatch(/outline\s*:\s*none/);

    // 3. Border upgrades from --nc-jade-mid to --nc-ally-teal on badge & upside effect boxes
    const shrineBadgeBlock = extractRuleBlock(css, '.nc-shrine-badge');
    const shrineUpsideBlock = extractRuleBlock(css, '.nc-shrine-effect--upside');
    const sanctuaryUpsideBlock = extractRuleBlock(css, '.nc-sanctuary-effect--upside');

    for (const [label, block] of [
      ['.nc-shrine-badge', shrineBadgeBlock],
      ['.nc-shrine-effect--upside', shrineUpsideBlock],
      ['.nc-sanctuary-effect--upside', sanctuaryUpsideBlock],
    ] as const) {
      expect(block, `Expected ${label} rule block`).toMatch(/border:\s*1px\s+solid\s+var\(--nc-ally-teal\)/);
      expect(block, `${label} must no longer use low-contrast --nc-jade-mid border`).not.toContain(
        'var(--nc-jade-mid)',
      );
    }

    // Verify WCAG 2.1 AA 3.0:1 non-text border contrast under normal vision AND Protanopia
    const allyTeal = resolveCssHexVar(css, '--nc-ally-teal');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel'); // card top surface #192238
    const modalTop: Rgb = [18, 30, 44]; // shrine modal header gradient top
    const badgeFill = compositeRgba([35, 78, 82], 0.45, modalTop);
    const upsideFill = compositeRgba([35, 78, 82], 0.34, bgPanel);

    for (const surface of [bgPanel, modalTop, badgeFill, upsideFill]) {
      expect(contrastRatio(allyTeal, surface)).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(simulateProtanopia(allyTeal), simulateProtanopia(surface))).toBeGreaterThanOrEqual(3.0);
    }
  });

  it('R13 P2-4: keeps back-row foe callouts cleanly above [J] 越排目标 pill (y=262..282, x=916..1016) on frame 0 and across flight in both normal and reducedMotion', () => {
    const pillRect = { left: 916, right: 1016, top: 262, bottom: 282 };

    for (const reducedMotion of [false, true]) {
      // Case A: single standard 20px hit callout on foeBack
      const hitDir = new BattleVfxDirector({ reducedMotion });
      hitDir.trigger(
        makeEvent({ id: `r13_back_hit_${reducedMotion}`, kind: 'hit', targetId: 'foe_2', value: 24 }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, element: 'metal' },
      );

      const hitSpy = createSpyCanvas();
      // reducedMotion gently fades in from alpha=0 at age=0ms, so sample from 20ms onward in reducedMotion
      const sampleSteps = reducedMotion ? [0.02, 0.04, 0.08, 0.16] : [0, 0.04, 0.08, 0.16];
      let firstSample = true;
      for (const dt of sampleSteps) {
        if (dt > 0) hitDir.update(dt);
        hitSpy.clearTexts();
        hitDir.draw(hitSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(hitSpy.texts.length).toBe(1);
        const t = hitSpy.texts[0]!;
        const halfW = Math.max(28, Math.ceil(t.text.length * t.fontSize * 0.48) + 6);
        const halfH = Math.ceil(t.fontSize * 0.6) + 4; // 16px for 20px hit callout

        // On frame 0 (and throughout reducedMotion), base spawn clears y = 256 cleanly (y <= 236 -> bottom <= 252)
        if (firstSample || reducedMotion) {
          expect(t.y, `reduced=${reducedMotion} dt=${dt} back-row hit spawn Y`).toBeLessThanOrEqual(236);
        }
        firstSample = false;
        expect(
          t.y + halfH,
          `reduced=${reducedMotion} dt=${dt} bottom (${t.y + halfH}) must clear foeBack exclusion top 256`,
        ).toBeLessThanOrEqual(256);

        const overlapsPill =
          t.x + halfW > pillRect.left &&
          t.x - halfW < pillRect.right &&
          t.y + halfH > pillRect.top &&
          t.y - halfH < pillRect.bottom;
        expect(overlapsPill, `reduced=${reducedMotion} dt=${dt} "${t.text}" (${t.x},${t.y}) overlaps [J] 越排目标`).toBe(
          false,
        );
      }

      // Case B: multi-callout back-row burst (crit + hit + weakness_add) must ALL clear [J] 越排目标 & HUD anchors
      const burstDir = new BattleVfxDirector({ reducedMotion });
      const events: readonly BattleEventView[] = [
        makeEvent({ id: `r13_b_crit_${reducedMotion}`, kind: 'crit', targetId: 'foe_2', value: 64 }),
        makeEvent({ id: `r13_b_hit_${reducedMotion}`, kind: 'hit', targetId: 'foe_2', value: 18 }),
        makeEvent({
          id: `r13_b_weak_${reducedMotion}`,
          kind: 'weakness_add',
          targetId: 'foe_2',
          value: 1,
          label: '弱+1',
        }),
      ];
      for (const ev of events) {
        burstDir.trigger(ev, {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeBack,
          element: 'fire',
        });
      }
      const burstSpy = createSpyCanvas();
      const rail = BATTLE_FIXED_ANCHORS.turnOrderRail;
      const burstSteps = reducedMotion ? [0.04, 0.06, 0.14] : [0, 0.06, 0.14];
      for (const dt of burstSteps) {
        if (dt > 0) burstDir.update(dt);
        burstSpy.clearTexts();
        burstDir.draw(burstSpy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(burstSpy.texts.length).toBeGreaterThanOrEqual(2);
        for (const t of burstSpy.texts) {
          const halfW = Math.max(28, Math.ceil(t.text.length * t.fontSize * 0.48) + 6);
          const halfH = Math.ceil(t.fontSize * 0.6) + 4;
          const overlapsPill =
            t.x + halfW > pillRect.left &&
            t.x - halfW < pillRect.right &&
            t.y + halfH > pillRect.top &&
            t.y - halfH < pillRect.bottom;
          expect(
            overlapsPill,
            `burst reduced=${reducedMotion} dt=${dt} "${t.text}" (${t.x},${t.y}) overlaps [J] 越排目标`,
          ).toBe(false);
          const overlapsRail =
            t.x + halfW > rail.x - 270 && t.x - halfW < rail.x + 270 && t.y - halfH < rail.y + 22;
          expect(
            overlapsRail,
            `burst reduced=${reducedMotion} dt=${dt} "${t.text}" (${t.x},${t.y}) overlaps turnOrderRail`,
          ).toBe(false);
        }
      }
    }
  });

  it('R13 P2-6a: sets highlightAction to null across all activeFainted onboarding branches while preserving living-ally skill0/pact highlights', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const mossUid = base.party.members[1]!.uid;

    // Branch 1: activeFainted + needsWeaknessSetup + ready weakness bench ally ([1] 檐鸣兽 w/ 2 charge)
    const faintedWithWeakBench: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 1,
        members: base.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 0 } : idx === 0 ? { ...m, charge: 2 } : m,
        ),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 10), weakness: 0 } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const vm1 = projectRunStateToViewModel(faintedWithWeakBench, { content: CONTENT_PACK });
    const hint1 = resolveExploreOnboardingHint(faintedWithWeakBench, vm1, 0, false, CONTENT_PACK);
    expect(hint1?.mode).toBe('battle_attack');
    expect(hint1?.text).toContain('当前主战已倒下');
    expect(hint1?.text).toContain('檐鸣兽');
    expect(hint1?.highlightAction).toBeNull();

    // Branch 2: activeFainted + needsWeaknessSetup + NO ready weakness bench ally (moss on cd=1)
    const faintedNoWeakBench: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: base.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 1 },
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 10), weakness: 0, statuses: [] } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const vm2 = projectRunStateToViewModel(faintedNoWeakBench, { content: CONTENT_PACK });
    const hint2 = resolveExploreOnboardingHint(faintedNoWeakBench, vm2, 0, false, CONTENT_PACK);
    expect(hint2?.mode).toBe('battle_attack');
    expect(hint2?.text).toContain('当前主战已倒下');
    expect(hint2?.text).toContain('切出存活夜兽接战');
    expect(hint2?.highlightAction).toBeNull();

    // Branch 3: activeFainted + foe already weakened / high pact chance (!needsWeaknessSetup)
    const faintedWeakenedFoe: RunState = {
      ...faintedWithWeakBench,
      battle: {
        ...faintedWithWeakBench.battle!,
        enemies: faintedWithWeakBench.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 2 } : e,
        ),
        pactFactors: {
          ...faintedWithWeakBench.battle!.pactFactors,
          weakness: 2,
          chanceBp: 4800,
          conditionMet: true,
        },
      },
    };
    const vm3 = projectRunStateToViewModel(faintedWeakenedFoe, { content: CONTENT_PACK });
    const hint3 = resolveExploreOnboardingHint(faintedWeakenedFoe, vm3, 0, false, CONTENT_PACK);
    expect(hint3?.mode).toBe('battle_attack');
    expect(hint3?.text).toContain('当前主战已倒下');
    expect(hint3?.text).toContain('[P]');
    expect(hint3?.highlightAction).toBeNull();

    // Control: living active ally preserves 'skill0' and 'pact' highlights untouched
    const livingVm = projectRunStateToViewModel(base, { content: CONTENT_PACK });
    const livingHint = resolveExploreOnboardingHint(base, livingVm, 0, false, CONTENT_PACK);
    expect(livingHint?.highlightAction).toBe('skill0');

    const livingPactReady: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        enemies: base.battle!.enemies.map((e, idx) => (idx === 0 ? { ...e, weakness: 2 } : e)),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 2,
          chanceBp: 4800,
          conditionMet: true,
        },
      },
    };
    const livingPactVm = projectRunStateToViewModel(livingPactReady, { content: CONTENT_PACK });
    const livingPactHint = resolveExploreOnboardingHint(livingPactReady, livingPactVm, 0, false, CONTENT_PACK);
    expect(livingPactHint?.mode).toBe('battle_pact');
    expect(livingPactHint?.highlightAction).toBe('pact');
  });

  it('R13 P2-6b (battleEntrance): caches banner linear gradient per CanvasRenderingContext2D so repeated arrive frames allocate 0 gradients', () => {
    const spyA = createSpyCanvas();
    const entrance = new BattleEntranceDirector();
    entrance.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: { x: 640, y: 360 },
      playerWorldPos: { x: 520, y: 360 },
      enemyName: '碑印兽',
      roundLabel: '第 1 回合',
      seed: 1337,
    });

    // Advance into 'arrive' phase where bannerAlpha > 0.01
    entrance.update(0.65);
    expect(entrance.getSnapshot().phase).toBe('arrive');
    expect(entrance.getSnapshot().bannerAlpha).toBeGreaterThan(0.05);

    // Frame 1 on spyA warms the WeakMap cache (1 gradient allocated)
    entrance.drawOverlay(spyA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(spyA.linearGradientCalls()).toBe(1);
    expect(spyA.saveDepth()).toBe(0);
    expect(spyA.nonFiniteCalls).toEqual([]);
    expect(spyA.domainViolations).toEqual([]);

    // Repeated frames across arrive phase must allocate strictly 0 linear gradients
    spyA.resetGradientCounts();
    for (let i = 0; i < 12; i += 1) {
      entrance.update(0.016);
      entrance.drawOverlay(spyA.ctx, VIEWPORT.width, VIEWPORT.height);
    }
    expect(spyA.linearGradientCalls()).toBe(0);
    expect(spyA.saveDepth()).toBe(0);
    expect(spyA.minSaveDepth()).toBe(0);
    expect(spyA.nonFiniteCalls).toEqual([]);
    expect(spyA.domainViolations).toEqual([]);

    // A second battle entrance on the same ctx with same subtitle presence still hits cache (0 allocations)
    entrance.start({
      isBoss: true,
      reducedMotion: false,
      enemyWorldPos: { x: 640, y: 360 },
      playerWorldPos: { x: 520, y: 360 },
      enemyName: '镇碑兽尊',
      roundLabel: '镇守遭遇 · 第 1 回合',
      seed: 2026,
    });
    entrance.update(1.0);
    expect(entrance.getSnapshot().bannerAlpha).toBeGreaterThan(0.05);
    entrance.drawOverlay(spyA.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(spyA.linearGradientCalls()).toBe(0);

    // Distinct CanvasRenderingContext2D gets its own WeakMap entry (no cross-ctx contamination)
    const spyB = createSpyCanvas();
    entrance.drawOverlay(spyB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(spyB.linearGradientCalls()).toBe(1);
    spyB.resetGradientCounts();
    entrance.drawOverlay(spyB.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(spyB.linearGradientCalls()).toBe(0);
  });

  it('R13 P2-6b (vfx drawImpactFlash): allocates 0 radial gradients on steady combat frames after per-ctx cache warmup', () => {
    const elements: readonly ElementId[] = ['fire', 'water', 'wood', 'metal', 'earth'];
    const spy = createSpyCanvas();
    const dir = new BattleVfxDirector({ reducedMotion: false });

    for (const element of elements) {
      for (const kind of ['hit', 'crit'] as const) {
        dir.clear();
        dir.trigger(
          makeEvent({ id: `r13_flash_warm_${element}_${kind}`, kind, targetId: 'foe_1', value: kind === 'crit' ? 58 : 26 }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element },
        );

        // Frame 1 for this (element, kind) on spy.ctx populates cache (<= 1 radial gradient)
        spy.resetGradientCounts();
        dir.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        expect(spy.radialGradientCalls()).toBeLessThanOrEqual(1);

        // Steady frames across the remaining lifetime of this impact_flash allocate strictly 0 radial gradients
        spy.resetGradientCounts();
        for (let f = 0; f < 10; f += 1) {
          dir.update(0.016);
          dir.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        }
        expect(spy.radialGradientCalls(), `${element}/${kind} steady flash frames must allocate 0 radial gradients`).toBe(0);

        // Follow-up strike of the same (element, kind) on the same ctx also allocates strictly 0 radial gradients
        dir.trigger(
          makeEvent({ id: `r13_flash_repeat_${element}_${kind}`, kind, targetId: 'foe_1', value: kind === 'crit' ? 62 : 28 }),
          { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element },
        );
        for (let f = 0; f < 6; f += 1) {
          dir.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
          dir.update(0.016);
        }
        expect(spy.radialGradientCalls(), `${element}/${kind} repeat strike must allocate 0 radial gradients`).toBe(0);
      }
    }

    expect(spy.saveDepth()).toBe(0);
    expect(spy.minSaveDepth()).toBe(0);
    expect(spy.nonFiniteCalls).toEqual([]);
    expect(spy.domainViolations).toEqual([]);
  });
});
