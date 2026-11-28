import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BATTLE_STAGE_SLOTS,
  HUD_BANDS,
  SPRITE_SIZES,
  VIEWPORT,
  createVisualRng,
  hashVisualSeed,
  type RoomMarker,
} from '../src/render/coords';
import {
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
  type StatusGlyphKind,
} from '../src/render/emblems';
import {
  CLAN_COLORS,
  CLAN_LABELS,
  ELEMENT_COLORS,
  ELEMENT_LABELS,
  PALETTE,
  PALETTE_NUM,
  contrastRatio,
  hexToNumber,
  hexToRgb,
  relativeLuminance,
  withAlpha,
  type ClanId,
  type ElementId,
} from '../src/render/palette';
import type { RelicCategory } from '../src/sim/index';

interface RecordedCanvasContext {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly paintColors: string[];
  readonly maxAbsCoord: () => number;
  readonly saveDepth: number;
}

function createMockCanvas2D(): RecordedCanvasContext {
  const ops: string[] = [];
  const paintColors: string[] = [];
  const state = {
    saveDepth: 0,
    maxAbs: 0,
    tx: 0,
    ty: 0,
    stack: [] as { tx: number; ty: number }[],
  };

  const recordLocal = (x: number, y: number): void => {
    state.maxAbs = Math.max(state.maxAbs, Math.abs(x), Math.abs(y));
  };

  const mock = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    save(): void {
      state.saveDepth += 1;
      state.stack.push({ tx: state.tx, ty: state.ty });
      ops.push('save');
    },
    restore(): void {
      state.saveDepth -= 1;
      const prev = state.stack.pop();
      if (prev) {
        state.tx = prev.tx;
        state.ty = prev.ty;
      }
      ops.push('restore');
    },
    translate(x: number, y: number): void {
      state.tx += x;
      state.ty += y;
      ops.push('translate');
    },
    beginPath(): void {
      ops.push('beginPath');
    },
    closePath(): void {
      ops.push('closePath');
    },
    moveTo(x: number, y: number): void {
      recordLocal(x, y);
      ops.push('moveTo');
    },
    lineTo(x: number, y: number): void {
      recordLocal(x, y);
      ops.push('lineTo');
    },
    arc(x: number, y: number, radius: number): void {
      recordLocal(Math.abs(x) + radius, Math.abs(y) + radius);
      ops.push('arc');
    },
    bezierCurveTo(_cp1x: number, _cp1y: number, _cp2x: number, _cp2y: number, x: number, y: number): void {
      recordLocal(x, y);
      ops.push('bezierCurveTo');
    },
    quadraticCurveTo(_cpx: number, _cpy: number, x: number, y: number): void {
      recordLocal(x, y);
      ops.push('quadraticCurveTo');
    },
    stroke(): void {
      paintColors.push(mock.strokeStyle);
      ops.push('stroke');
    },
    fill(): void {
      paintColors.push(mock.fillStyle);
      ops.push('fill');
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      recordLocal(x, y);
      recordLocal(x + w, y + h);
      paintColors.push(mock.strokeStyle);
      ops.push('strokeRect');
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      recordLocal(x, y);
      recordLocal(x + w, y + h);
      paintColors.push(mock.fillStyle);
      ops.push('fillRect');
    },
    setLineDash(): void {
      ops.push('setLineDash');
    },
  };

  return {
    ctx: mock as unknown as CanvasRenderingContext2D,
    ops,
    paintColors,
    maxAbsCoord: () => state.maxAbs,
    get saveDepth() {
      return state.saveDepth;
    },
  };
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

describe('Nightcodex locked palette and WCAG AA guards', () => {
  const darkSurfaces = [
    PALETTE.bgAbyss,
    PALETTE.bgIndigo,
    PALETTE.bgPanel,
    PALETTE.bgElevated,
  ] as const;

  const textForegrounds = [
    PALETTE.textPrimary,
    PALETTE.textSecondary,
    PALETTE.textMuted,
    PALETTE.amberPrimary,
    PALETTE.amberBright,
    PALETTE.allyTeal,
    PALETTE.foeOchre,
    PALETTE.dangerCoral,
    PALETTE.weaknessViolet,
    PALETTE.jadeBright,
    PALETTE.elMetal,
    PALETTE.elWood,
    PALETTE.elWater,
    PALETTE.elFire,
    PALETTE.elEarth,
    PALETTE.clanCorrode,
    PALETTE.clanSeal,
    PALETTE.clanEcho,
    PALETTE.clanEmber,
  ] as const;

  it('meets WCAG AA (>= 4.5:1) for all foreground text tokens on all 4 dark surfaces', () => {
    for (const fg of textForegrounds) {
      for (const bg of darkSurfaces) {
        expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrastRatio(PALETTE.textPrimary, PALETTE.bgElevated)).toBeGreaterThanOrEqual(10.0);
    expect(contrastRatio(PALETTE.textOnAmber, PALETTE.amberPrimary)).toBeGreaterThanOrEqual(8.0);
    expect(contrastRatio(PALETTE.textOnAmber, PALETTE.amberBright)).toBeGreaterThanOrEqual(11.0);
  });

  it('meets WCAG 1.4.11 (>= 3.0:1) for structural borderStrong on all 4 dark surfaces', () => {
    for (const bg of darkSurfaces) {
      expect(contrastRatio(PALETTE.borderStrong, bg)).toBeGreaterThanOrEqual(3.0);
    }
  });

  it('keeps numeric Phaser palette tokens and color helpers consistent', () => {
    expect(PALETTE_NUM.bgAbyss).toBe(0x0b0f1a);
    expect(PALETTE_NUM.amberPrimary).toBe(0xe2a44f);
    expect(hexToNumber(PALETTE.jadeBright)).toBe(PALETTE_NUM.jadeBright);
    expect(hexToRgb(PALETTE.bgIndigo)).toEqual({ r: 18, g: 25, b: 43 });
    expect(withAlpha(PALETTE.amberPrimary, 0.5)).toBe('rgba(226, 164, 79, 0.500)');
    expect(withAlpha(PALETTE.amberPrimary, 2)).toBe('rgba(226, 164, 79, 1.000)');
    expect(withAlpha(PALETTE.amberPrimary, -1)).toBe('rgba(226, 164, 79, 0.000)');
    expect(relativeLuminance(PALETTE.bgAbyss)).toBeLessThan(relativeLuminance(PALETTE.bgElevated));
  });

  it('defines complete labels and colors for all 5 elements and 4 clans', () => {
    const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    const clans: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
    for (const el of elements) {
      expect(ELEMENT_LABELS[el].length).toBeGreaterThan(0);
      expect(ELEMENT_COLORS[el]).toMatch(/^#[0-9A-F]{6}$/);
    }
    for (const clan of clans) {
      expect(CLAN_LABELS[clan].name.length).toBeGreaterThan(0);
      expect(CLAN_LABELS[clan].short.length).toBe(1);
      expect(CLAN_COLORS[clan]).toMatch(/^#[0-9A-F]{6}$/);
    }
  });
});

describe('Nightcodex coordinate conventions and presentation hashing', () => {
  it('enforces minimum font floor >= 12px and separated dual back-row battle slots', () => {
    expect(VIEWPORT.minFontPx).toBeGreaterThanOrEqual(12);
    expect(SPRITE_SIZES.icon).toBe(32);
    expect(SPRITE_SIZES.portrait).toBe(128);
    expect(BATTLE_STAGE_SLOTS.allyBack).toBe(BATTLE_STAGE_SLOTS.allyBackSlots[0]);
    expect(BATTLE_STAGE_SLOTS.foeBack).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[0]);

    const [a0, a1] = BATTLE_STAGE_SLOTS.allyBackSlots;
    const [f0, f1] = BATTLE_STAGE_SLOTS.foeBackSlots;
    const allyDist = Math.hypot(a0.x - a1.x, a0.y - a1.y);
    const foeDist = Math.hypot(f0.x - f1.x, f0.y - f1.y);
    expect(allyDist).toBeGreaterThanOrEqual(100);
    expect(foeDist).toBeGreaterThanOrEqual(100);

    const allSlots = [
      BATTLE_STAGE_SLOTS.allyFront,
      a0,
      a1,
      BATTLE_STAGE_SLOTS.foeFront,
      f0,
      f1,
    ];
    for (const pt of allSlots) {
      expect(pt.x).toBeGreaterThan(HUD_BANDS.stageRect.x);
      expect(pt.x).toBeLessThan(HUD_BANDS.stageRect.x + HUD_BANDS.stageRect.width);
      expect(pt.y).toBeGreaterThan(HUD_BANDS.stageRect.y);
      expect(pt.y).toBeLessThan(HUD_BANDS.stageRect.y + HUD_BANDS.stageRect.height);
    }
  });

  it('produces deterministic visual hashes and [0, 1) RNG streams', () => {
    const h1 = hashVisualSeed('ink_corrode_01');
    const h2 = hashVisualSeed('ink_corrode_01');
    const h3 = hashVisualSeed('jade_seal_02');
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const rngA = createVisualRng(h1);
    const rngB = createVisualRng(h2);
    for (let i = 0; i < 16; i++) {
      const va = rngA();
      const vb = rngB();
      expect(va).toBe(vb);
      expect(va).toBeGreaterThanOrEqual(0);
      expect(va).toBeLessThan(1);
    }
  });
});

describe('Procedural 1-bit emblem renderers', () => {
  const clans: readonly ClanId[] = ['corrode', 'seal', 'echo', 'ember'];
  const elements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
  const markers: readonly RoomMarker[] = [
    'entrance',
    'encounter',
    'relic',
    'sanctuary',
    'exit',
    'boss',
  ];
  const statuses: readonly StatusGlyphKind[] = [
    'shield',
    'weakness',
    'hostility',
    'charge',
    'ally',
    'foe',
  ];
  const categories: readonly RelicCategory[] = ['combat', 'dungeon', 'pact'];

  it('keeps strict 1-bit monochrome purity and bounded coordinates across 16/24/32px for every emblem', () => {
    const assertMonochromeAndBounds = (mock: RecordedCanvasContext, size: number): void => {
      expect(mock.saveDepth).toBe(0);
      expect(mock.paintColors.length).toBeGreaterThan(0);
      const uniqueColors = new Set(mock.paintColors);
      expect(uniqueColors.size).toBe(1);
      expect(uniqueColors.has(PALETTE.textPrimary)).toBe(true);
      for (const c of mock.paintColors) {
        expect(c.startsWith('rgba(')).toBe(false);
      }
      expect(mock.maxAbsCoord()).toBeLessThanOrEqual(size * 0.5 + 0.01);
    };

    for (const size of [16, 24, 32]) {
      for (const clan of clans) {
        const mono = createMockCanvas2D();
        drawClanEmblem(mono.ctx, clan, 32, 32, size, { monochrome: true });
        assertMonochromeAndBounds(mono, size);

        const col = createMockCanvas2D();
        drawClanEmblem(col.ctx, clan, 32, 32, size);
        expect(col.saveDepth).toBe(0);
        expect(col.maxAbsCoord()).toBeLessThanOrEqual(size * 0.5 + 0.01);
      }

      for (const el of elements) {
        const mono = createMockCanvas2D();
        drawElementEmblem(mono.ctx, el, 32, 32, size, { monochrome: true });
        assertMonochromeAndBounds(mono, size);

        const col = createMockCanvas2D();
        drawElementEmblem(col.ctx, el, 32, 32, size);
        expect(col.saveDepth).toBe(0);
        expect(col.maxAbsCoord()).toBeLessThanOrEqual(size * 0.5 + 0.01);
      }

      for (const marker of markers) {
        const mono = createMockCanvas2D();
        drawRoomMarker(mono.ctx, marker, 32, 32, size, { monochrome: true });
        assertMonochromeAndBounds(mono, size);

        const col = createMockCanvas2D();
        drawRoomMarker(col.ctx, marker, 32, 32, size);
        expect(col.saveDepth).toBe(0);
        expect(col.maxAbsCoord()).toBeLessThanOrEqual(size * 0.5 + 0.01);
      }

      for (const status of statuses) {
        const mono = createMockCanvas2D();
        drawStatusGlyph(mono.ctx, status, 32, 32, size, { monochrome: true });
        assertMonochromeAndBounds(mono, size);
      }

      for (const cat of categories) {
        const mono = createMockCanvas2D();
        drawRelicCategoryEmblem(mono.ctx, cat, 32, 32, size, { monochrome: true });
        assertMonochromeAndBounds(mono, size);
      }
    }
  });

  it('activates simplified 16px LOD geometry for seal and water emblems versus 24px', () => {
    const seal16 = createMockCanvas2D();
    const seal24 = createMockCanvas2D();
    drawClanEmblem(seal16.ctx, 'seal', 16, 16, 16);
    drawClanEmblem(seal24.ctx, 'seal', 16, 16, 24);
    expect(seal16.ops.filter((op) => op === 'lineTo').length).toBeLessThan(
      seal24.ops.filter((op) => op === 'lineTo').length,
    );

    const water16 = createMockCanvas2D();
    const water24 = createMockCanvas2D();
    drawElementEmblem(water16.ctx, 'water', 16, 16, 16);
    drawElementEmblem(water24.ctx, 'water', 16, 16, 24);
    expect(water16.ops.filter((op) => op === 'stroke').length).toBe(1);
    expect(water24.ops.filter((op) => op === 'stroke').length).toBe(2);
  });

  it('safely no-ops on marker="none" and non-positive or non-finite inputs', () => {
    const mock = createMockCanvas2D();
    drawRoomMarker(mock.ctx, 'none', 10, 10, 24);
    drawClanEmblem(mock.ctx, 'seal', 10, 10, 0);
    drawElementEmblem(mock.ctx, 'fire', Number.NaN, 10, 24);
    drawStatusGlyph(mock.ctx, 'shield', 10, 10, -5);
    drawRelicCategoryEmblem(mock.ctx, 'pact', 10, 10, Number.POSITIVE_INFINITY);
    expect(mock.ops.length).toBe(0);
    expect(mock.saveDepth).toBe(0);
  });
});

describe('Originality redline across art bible and visual language modules', () => {
  it('contains zero forbidden franchise terminology', () => {
    const forbidden = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];
    const files = [
      'docs/ART.md',
      'src/render/palette.ts',
      'src/render/coords.ts',
      'src/render/emblems.ts',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8').toLowerCase();
      for (const word of forbidden) {
        expect(content.includes(word)).toBe(false);
      }
    }
  });
});
