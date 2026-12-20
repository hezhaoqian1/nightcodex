/**
 * Push #44 (`R69-B8X`) — Close remaining 16781 R139 Top-5 visual issues (#1, #2, #4, #5):
 *  1. [R139 Top #1] `.nc-target-popover--overflow` bottom feather mask & scroll-padding-bottom >= 10px.
 *  2. [R139 Top #2] `08-battle-skill-popover@720p` blocked status & 3-line desc line-height >= 1.30.
 *  3. [R139 Top #4] Back-foe Canvas mini-intent compact formatting avoiding ~60% horizontal squash.
 *  4. [R139 Top #5] Floor-1 `夜墟探路 · 1/4` copy <= 34 chars (eliminates 720p `"谱！"` orphan wrap).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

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

import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun } from '../src/sim/index';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveExploreOnboardingHint } from '../src/scenes/sceneHelpers';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { EnemyIntentView, UnitView } from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function makeFakeCanvasCtx() {
  const texts: Array<{ text: string; maxWidth?: number }> = [];
  const ctx = {
    fillStyle: '#0B0F1A',
    strokeStyle: '#0B0F1A',
    lineWidth: 1,
    globalAlpha: 1,
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'middle',
    lineCap: 'butt',
    lineJoin: 'miter',
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    setLineDash() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    measureText(text: string) {
      let w = 0;
      for (const ch of text) {
        w += ch.charCodeAt(0) > 0x7f ? 11.5 : 7;
      }
      return { width: w };
    },
    fillText(text: string, _x: number, _y: number, maxWidth?: number) {
      texts.push({ text, maxWidth });
    },
    strokeText() {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts };
}

function makeBackFoeUnit(overrides?: Partial<UnitView>): UnitView {
  return {
    instanceId: 'foe-back-1',
    speciesId: 'seal_slip',
    name: '简印兽',
    side: 'foe',
    element: 'water',
    clan: 'seal',
    row: 'back',
    hp: 42,
    maxHp: 56,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 0,
    maxCharge: null,
    isActive: false,
    isBoss: false,
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

describe('[R69-B8X #1 & #2] Target popover overflow bottom feathering & 720p blocked skill popover line-height', () => {
  it('adds unmasked bottom-border feather mask (>=0.86 alpha, bottom 3px at alpha=1) & scroll-padding-bottom >= 10px to .nc-target-popover--overflow', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const match = /\.nc-target-popover--overflow\s*\{([^}]*)\}/.exec(css);
    expect(match, 'Missing .nc-target-popover--overflow rule').not.toBeNull();
    const body = match![1]!;
    expect(body).toMatch(/border-bottom-style:\s*dashed/);
    expect(body).toMatch(/mask-image:\s*linear-gradient\(/);
    expect(body).toMatch(/-webkit-mask-image:\s*linear-gradient\(/);
    // [R149-P1-1]: Keep bottom 3px border+inset 100% unmasked (alpha=1) & never dip fade below 0.86 alpha
    expect(body).toMatch(/rgba\(14,\s*20,\s*34,\s*0\.8[6-9]\)\s*calc\(100%\s*-\s*3px\)/);
    expect(body).toMatch(/rgba\(14,\s*20,\s*34,\s*1\)\s*calc\(100%\s*-\s*3px\)/);
    expect(body).toMatch(/rgba\(14,\s*20,\s*34,\s*1\)\s*100%/);
    expect(body).not.toMatch(/rgba\(14,\s*20,\s*34,\s*0\.[0-7]/);
    const spbMatch = /scroll-padding-bottom:\s*(\d+)px/.exec(body);
    expect(spbMatch, 'Missing scroll-padding-bottom on .nc-target-popover--overflow').not.toBeNull();
    expect(Number(spbMatch![1])).toBeGreaterThanOrEqual(10);
  });

  it('lifts 720p blocked skill popover status & 3-line desc line-height to >= 1.30 while preserving r33/r46 base rules', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const idx780 = css.indexOf('@media (max-height: 780px)');
    const idx660 = css.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);
    const block780 = css.slice(idx780, idx660);

    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-status\s*\{[^}]*line-height:\s*1\.18/);

    const statusMatch =
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-status\s*\{([^}]*)\}/.exec(
        block780,
      );
    expect(statusMatch, 'Missing higher-specificity 720p blocked .nc-skill-pop-status override').not.toBeNull();
    const statusLh = /line-height:\s*([0-9.]+)/.exec(statusMatch![1]!);
    expect(statusLh).not.toBeNull();
    expect(Number(statusLh![1])).toBeGreaterThanOrEqual(1.3);

    const descMatch =
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\.nc-skill-popover--impact-compact\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/.exec(
        block780,
      );
    expect(descMatch, 'Missing higher-specificity 720p blocked compact .nc-skill-pop-desc override').not.toBeNull();
    const descLh = /line-height:\s*([0-9.]+)(px)?/.exec(descMatch![1]!);
    expect(descLh).not.toBeNull();
    const descLhRatio = descLh![2] === 'px' ? Number(descLh![1]) / 12 : Number(descLh![1]);
    expect(descLhRatio).toBeGreaterThanOrEqual(1.3);
  });
});

describe('[R69-B8X #3] Back-foe Canvas mini-intent compaction prevents ~60% horizontal glyph squash', () => {
  it('compacts 2-char status tokens first, shortens trailing · 先手 -> ·先 in strict O(N), and preserves short intents verbatim', () => {
    const scene = new ExploreScene() as unknown as {
      drawBackFoeMiniPlate: (
        ctx: CanvasRenderingContext2D,
        foe: UnitView,
        pos: { readonly x: number; readonly y: number },
        intent: EnemyIntentView | null,
        isSelectedTarget: boolean,
        isFrontCleared: boolean,
        backSnipeKeys: readonly string[],
        hostility: number | null,
      ) => void;
      dispose: () => void;
    };
    const foe = makeBackFoeUnit();
    const longIntent: EnemyIntentView = {
      actorUid: foe.instanceId,
      kind: 'snipe',
      label: '袭后[2] 预计 8 伤，施加 1 层封能与 2 层易伤（先手）',
      shortLabel: '▲ 袭后[2] 8伤 +1封能/+2易伤 · 先手',
      estimatedDamage: 8,
      targetRow: 'back',
      actsFirst: true,
    };
    const shortIntent: EnemyIntentView = {
      actorUid: foe.instanceId,
      kind: 'snipe',
      label: '袭后 预计 8 伤',
      shortLabel: '▲ 袭后 8伤',
      estimatedDamage: 8,
      targetRow: 'back',
      actsFirst: false,
    };

    try {
      const longRec = makeFakeCanvasCtx();
      scene.drawBackFoeMiniPlate(longRec.ctx, foe, { x: 1080, y: 310 }, longIntent, false, false, [], null);
      const longDrawn = longRec.texts.find((t) => t.text.startsWith('▲'));
      expect(longDrawn, 'Long back-foe intent must be drawn').toBeDefined();
      // [R149-P2-1]: Compact 2-char tokens FIRST and preserve compact first-strike cue (`·先`) when it fits
      expect(longDrawn!.text, 'Should compact 2-char status tokens (+1封/+2易)').toContain('+1封/+2易');
      expect(longDrawn!.text, 'Should preserve first-strike cue ·先 instead of dropping actsFirst').toContain('·先');
      const longNaturalW = longRec.ctx.measureText(longDrawn!.text).width;
      const longMaxW = longDrawn!.maxWidth ?? longNaturalW;
      expect(
        longMaxW / longNaturalW,
        `Back-foe mini-intent "${longDrawn!.text}" (w=${longNaturalW.toFixed(1)}, maxW=${longMaxW.toFixed(1)}) must not squash below 0.80x`,
      ).toBeGreaterThanOrEqual(0.8);

      // [R149-P1-2]: Strict O(N) tail scan — 60,000-space adversarial string must complete in < 30ms (0 ReDoS backtracking)
      const hostileReDosIntent: EnemyIntentView = {
        actorUid: foe.instanceId,
        kind: 'snipe',
        label: '袭后',
        shortLabel: `▲${' '.repeat(60000)}先手`,
        estimatedDamage: 8,
        targetRow: 'back',
        actsFirst: true,
      };
      const redosRec = makeFakeCanvasCtx();
      const t0 = performance.now();
      expect(() =>
        scene.drawBackFoeMiniPlate(redosRec.ctx, foe, { x: 1080, y: 310 }, hostileReDosIntent, false, false, [], null),
      ).not.toThrow();
      expect(performance.now() - t0, '60k-space adversarial miniText must stay strict O(N) < 30ms').toBeLessThan(30);

      const shortRec = makeFakeCanvasCtx();
      scene.drawBackFoeMiniPlate(shortRec.ctx, foe, { x: 1080, y: 310 }, shortIntent, false, false, [], null);
      const shortDrawn = shortRec.texts.find((t) => t.text.startsWith('▲ 袭后'));
      expect(shortDrawn?.text, 'Short back-foe intent must stay verbatim').toBe('▲ 袭后 8伤');
    } finally {
      scene.dispose();
    }
  });
});

describe('[R69-B8X #4] Floor-1 coach strip 夜墟探路 · 1/4 copy avoids 720p 2-char orphan wrap', () => {
  it('keeps 夜墟探路 · 1/4 text <= 34 chars while preserving WASD and 结契 guidance', () => {
    const baseRun = createRun(20270187, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const run = {
      ...baseRun,
      stats: { ...baseRun.stats, stepsTaken: 7 },
    };
    const baseVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const vm = {
      ...baseVm,
      dungeon: {
        ...baseVm.dungeon,
        turn: 7,
        floorTelemetry: {
          ...baseVm.dungeon.floorTelemetry!,
          remainingRoamers: 3,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          stairsStatus: 'undiscovered' as const,
        },
      },
    };
    const hint = resolveExploreOnboardingHint(run, vm, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('夜墟探路 · 1/4');
    expect(hint!.text).toContain('WASD');
    expect(hint!.text).toContain('结契');
    expect(hint!.text.length, `Coach strip "${hint!.text}" must be <= 34 chars for single-line 720p`).toBeLessThanOrEqual(34);
  });
});

describe('[R69-B8X #5] Global hard redlines across Push #44 touched files', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, and zero forbidden patterns', () => {
    const cleanCss = stripCssComments(readRepoFile('src/ui/styles.css'));
    expect((cleanCss.match(/\{/g) ?? []).length).toBe((cleanCss.match(/\}/g) ?? []).length);
    expect(cleanCss.indexOf('@media (max-height: 780px)')).toBeGreaterThan(-1);
    expect(cleanCss.indexOf('@media (max-height: 660px)')).toBeGreaterThan(
      cleanCss.indexOf('@media (max-height: 780px)'),
    );
    expect(cleanCss).not.toMatch(/100vh|backdrop-filter\s*:(?!\s*none\b)|blur\(/i);

    for (const rel of ['src/scenes/ExploreScene.ts', 'src/scenes/sceneHelpers.ts']) {
      const src = readRepoFile(rel);
      expect(src, `${rel} forbidden directive`).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src, `${rel} forbidden innerHTML/Math.random`).not.toMatch(/\.innerHTML\b|Math\.random\s*\(/);
      expect(src, `${rel} forbidden star`).not.toContain('★');
    }
  });
});
