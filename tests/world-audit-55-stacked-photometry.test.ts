import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  COURTYARD_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  SEAL_COURT_ARCHITECTURE_PIGMENTS,
  drawThemedFloorSurface,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

const MACHADO_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

function get19Foregrounds(floor: FloorNumber): readonly (readonly [string, Rgb])[] {
  return [
    ['textPrimary', hexToRgb(PALETTE.textPrimary)],
    ['textSecondary', hexToRgb(PALETTE.textSecondary)],
    ['textMuted', hexToRgb(PALETTE.textMuted)],
    ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
    ['amberBright', hexToRgb(PALETTE.amberBright)],
    ['allyTeal', hexToRgb(PALETTE.allyTeal)],
    ['foeOchre', hexToRgb(PALETTE.foeOchre)],
    ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
    ['jadeBright', hexToRgb(PALETTE.jadeBright)],
    ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
    ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
    ['clanEcho', hexToRgb(PALETTE.clanEcho)],
    ['clanEmber', hexToRgb(PALETTE.clanEmber)],
    [`wallRimColor${floor}F`, hexToRgb(FLOOR_THEMES[floor].palette.wallRimColor)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
  ];
}

function channelToLinear(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: Rgb): number {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function cvdLuminance(rgb: Rgb, m: Matrix3x3): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function lumContrast(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function parseColorStyle(style: string): Rgba | null {
  if (style.startsWith('#') && style.length === 7) {
    const rgb = hexToRgb(style);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
  if (m === null) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
}

function assertMinContrast19x4(
  bgRgb: Rgb,
  floor: FloorNumber,
  minRequired: number,
  label: string,
): { readonly lum: number; readonly minCR: number; readonly worstPair: string } {
  const bgLum = rgbLuminance(bgRgb);
  let minCR = Number.POSITIVE_INFINITY;
  let worstPair = '';
  for (const [fgName, fgRgb] of get19Foregrounds(floor)) {
    const crNormal = lumContrast(rgbLuminance(fgRgb), bgLum);
    if (crNormal < minCR) {
      minCR = crNormal;
      worstPair = `${fgName}[Normal]`;
    }
    expect(
      crNormal,
      `${label} vs ${fgName} [Normal] CR=${crNormal.toFixed(3)} >= ${minRequired}`,
    ).toBeGreaterThanOrEqual(minRequired);

    for (const [modeName, matrix] of MACHADO_MODES) {
      const crCvd = lumContrast(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix));
      if (crCvd < minCR) {
        minCR = crCvd;
        worstPair = `${fgName}[${modeName}]`;
      }
      expect(
        crCvd,
        `${label} vs ${fgName} [${modeName}] CR=${crCvd.toFixed(3)} >= ${minRequired}`,
      ).toBeGreaterThanOrEqual(minRequired);
    }
  }
  return { lum: bgLum, minCR, worstPair };
}

interface RecordedStroke {
  readonly style: string;
  readonly lineWidth: number;
  readonly segs: readonly (readonly [number, number, number, number])[];
}

interface StyleRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly styles: string[];
}

function createStyleRecorder(): StyleRecorder {
  const strokes: RecordedStroke[] = [];
  const styles: string[] = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let curSegs: Array<readonly [number, number, number, number]> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : 'gradient';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : 'gradient';
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    save(): void {},
    restore(): void {},
    translate(): void {},
    scale(): void {},
    setLineDash(): void {},
    beginPath(): void {
      curSegs = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number): void {
      subStart = [x, y];
      curPt = [x, y];
    },
    lineTo(x: number, y: number): void {
      if (curPt !== null) {
        curSegs.push([curPt[0], curPt[1], x, y]);
      } else {
        subStart = [x, y];
      }
      curPt = [x, y];
    },
    rect(x: number, y: number, w: number, h: number): void {
      curSegs.push([x, y, x + w, y], [x + w, y, x + w, y + h], [x + w, y + h, x, y + h], [x, y + h, x, y]);
      subStart = [x, y];
      curPt = [x, y];
    },
    arc(): void {},
    closePath(): void {
      if (curPt !== null && subStart !== null) {
        curSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
      }
      curPt = subStart;
    },
    fillRect(): void {
      styles.push(fillStyle);
    },
    fill(): void {
      styles.push(fillStyle);
    },
    stroke(): void {
      styles.push(strokeStyle);
      strokes.push({ style: strokeStyle, lineWidth, segs: curSegs.slice() });
    },
    strokeRect(): void {},
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    strokes,
    styles,
  };
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

describe('[R55][WORLD-AUD-55.3][P1] Stacked Photometry & Anti-Inversion Closure (3F sandstoneSlab & 1F brazierBorder)', () => {
  it('1. 3F sandstoneSlab bare headroom clears L <= 0.016, L < L(wallCap), and 19-FG x N/P/D/T >= 5.0:1', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const wallCap3Lum = relativeLuminance(p3.wallCap);
    const slabHex = SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab;
    const slabRgb = hexToRgb(slabHex);

    const bareRes = assertMinContrast19x4(slabRgb, 3, 5.0, `3F sandstoneSlab bare (${slabHex})`);
    expect(bareRes.lum, `3F sandstoneSlab bare L=${bareRes.lum.toFixed(5)} <= 0.016`).toBeLessThanOrEqual(0.016);
    expect(bareRes.lum, `3F sandstoneSlab bare L < wallCap (${wallCap3Lum.toFixed(5)})`).toBeLessThan(wallCap3Lum);
  });

  it('2. 3F sandstoneSlab + Pass 2a-seal focal (#E2A44F@0.0365) & player (@0.0295) embers clear L <= 0.022 and 19-FG x N/P/D/T >= 4.5:1', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const wallCap3Lum = relativeLuminance(p3.wallCap);
    const slabRgb = hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);

    for (const [label, alpha] of [
      ['3F sandstoneSlab + Pass 2a-seal focal ember (#E2A44F@0.0365)', 0.0365],
      ['3F sandstoneSlab + Pass 2a-seal player ember (#E2A44F@0.0295)', 0.0295],
    ] as const) {
      const comp = blendRgb(amberRgb, slabRgb, alpha);
      const res = assertMinContrast19x4(comp, 3, 4.5, label);
      expect(res.lum, `${label} L=${res.lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(res.lum, `${label} L < wallCap`).toBeLessThan(wallCap3Lum);
    }
  });

  it('3. 3F sandstoneSlab + ALL rendered blockBias===0 subtle static motifs (innerBevel@0.28, glyphBevel@0.30, steppedSeal@0.32) clear L ceilings and 19-FG x N/P/D/T >= 4.5:1', () => {
    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const wallCap3Lum = relativeLuminance(p3.wallCap);
    const slabHex = SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab;
    const slabRgb = hexToRgb(slabHex);
    const trimSubtleRgb = hexToRgb(p3.wallTrimSubtle);
    const trimSubtlePrefix = `rgba(${trimSubtleRgb.r}, ${trimSubtleRgb.g}, ${trimSubtleRgb.b},`;

    const size = 48;
    const inset = size * 0.16;
    const innerHi = size - inset;
    let checkedSlabTiles = 0;
    let checkedInnerBevels = 0;
    let checkedSteppedSeals = 0;
    let checkedGlyphBevels = 0;

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;
        if (blockBias !== 0) continue;
        checkedSlabTiles += 1;

        const rec = createStyleRecorder();
        drawThemedFloorSurface(rec.ctx, theme3, gx, gy, 0, 0, size, 'none');
        const isPlinthAnchor = rec.styles.includes(p3.wallShadowInk);

        expect(
          rec.strokes.some((st) => st.style === slabHex && Math.abs(st.lineWidth - size * 0.888) < 1e-4),
          `3F raised (${gx},${gy}) emits sandstoneSlab (${slabHex})`,
        ).toBe(true);

        for (const st of rec.strokes) {
          if (!st.style.startsWith(trimSubtlePrefix)) continue;
          const parsed = parseColorStyle(st.style);
          if (parsed === null) continue;
          const inInner =
            st.segs.length > 0 &&
            st.segs.every(
              ([x0, y0, x1, y1]) =>
                Math.min(x0, x1) >= inset - 0.1 &&
                Math.max(x0, x1) <= innerHi + 0.1 &&
                Math.min(y0, y1) >= inset - 0.1 &&
                Math.max(y0, y1) <= innerHi + 0.1,
            );
          if (!inInner) continue;

          const comp = blendRgb(trimSubtleRgb, slabRgb, parsed.a);
          const res = assertMinContrast19x4(
            comp,
            3,
            4.5,
            `3F sandstoneSlab + subtle motif (${st.style}) at (${gx},${gy})`,
          );
          expect(res.lum, `3F sandstoneSlab + ${st.style} L < wallCap`).toBeLessThan(wallCap3Lum);

          if (Math.abs(parsed.a - 0.28) < 0.005 && !isPlinthAnchor) {
            checkedInnerBevels += 1;
            expect(res.lum, `3F sandstoneSlab + innerBevel@0.28 L=${res.lum.toFixed(5)} <= 0.024`).toBeLessThanOrEqual(
              0.024,
            );
          } else if (Math.abs(parsed.a - 0.32) < 0.005) {
            checkedSteppedSeals += 1;
            expect(res.lum, `3F sandstoneSlab + steppedSeal@0.32 L=${res.lum.toFixed(5)} <= 0.025`).toBeLessThanOrEqual(
              0.025,
            );
          } else if (Math.abs(parsed.a - 0.3) < 0.005) {
            checkedGlyphBevels += 1;
            expect(res.lum, `3F sandstoneSlab + glyphBevel@0.30 L=${res.lum.toFixed(5)} <= 0.024`).toBeLessThanOrEqual(
              0.024,
            );
          }
        }
      }
    }

    expect(checkedSlabTiles).toBe(32);
    expect(checkedInnerBevels, '8x8 grid exercises raised sandstone innerBevel@0.28').toBeGreaterThanOrEqual(16);
    expect(checkedSteppedSeals, '8x8 grid exercises raised sandstone steppedSeal@0.32').toBeGreaterThanOrEqual(6);
    expect(checkedGlyphBevels, '8x8 grid exercises raised sandstone glyphBevel@0.30').toBeGreaterThanOrEqual(4);
  });

  it('4. 3F sandstoneSlab + rendered blockBias===0 plinthBracket eliminates static wall/floor inversion (L <= 0.034 < L(wallCap)) and clears 19-FG x N/P/D/T >= 4.5:1 while keeping blockBias===1 recessed brackets safe', () => {
    const theme3 = FLOOR_THEMES[3];
    const p3 = theme3.palette;
    const wallCap3Lum = relativeLuminance(p3.wallCap);
    const slabHex = SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab;
    const slabRgb = hexToRgb(slabHex);
    const slabLum = rgbLuminance(slabRgb);
    const trimStrongRgb = hexToRgb(p3.wallTrimStrong);
    const abyss3Rgb = hexToRgb(p3.abyssBg);
    const trimStrongPrefix = `rgba(${trimStrongRgb.r}, ${trimStrongRgb.g}, ${trimStrongRgb.b},`;

    const size = 48;
    const inset = size * 0.16;
    const innerHi = size - inset;
    let checkedAnchorBrackets = 0;
    let checkedPlainBrackets = 0;
    let checkedRecessedBrackets = 0;

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const checker = (gx + gy) & 1;
        if (checker !== 0) continue;
        const blockBias = (((Math.floor(gx / 2) + Math.floor(gy / 2)) % 2) + 2) % 2;

        const rec = createStyleRecorder();
        drawThemedFloorSurface(rec.ctx, theme3, gx, gy, 0, 0, size, 'none');
        const isPlinthAnchor = rec.styles.includes(p3.wallShadowInk);

        const innerBracketStrokes = rec.strokes.filter(
          (st) =>
            st.style.startsWith(trimStrongPrefix) &&
            st.segs.length === 8 &&
            st.segs.every(
              ([x0, y0, x1, y1]) =>
                Math.min(x0, x1) >= inset - 0.1 &&
                Math.max(x0, x1) <= innerHi + 0.1 &&
                Math.min(y0, y1) >= inset - 0.1 &&
                Math.max(y0, y1) <= innerHi + 0.1,
            ),
        );
        expect(innerBracketStrokes.length, `3F even (${gx},${gy}) emits 1 inner ritual bracket stroke`).toBe(1);
        const brk = innerBracketStrokes[0];
        if (brk === undefined) continue;
        const parsed = parseColorStyle(brk.style);
        expect(parsed).not.toBeNull();
        if (parsed === null) continue;

        if (blockBias === 0) {
          expect(parsed.a, `3F raised (${gx},${gy}) plinthBracket alpha=${parsed.a} <= 0.14`).toBeLessThanOrEqual(0.14);
          expect(parsed.a, `3F raised (${gx},${gy}) plinthBracket alpha=${parsed.a} >= 0.10`).toBeGreaterThanOrEqual(
            0.1,
          );
          const comp = blendRgb(trimStrongRgb, slabRgb, parsed.a);
          const res = assertMinContrast19x4(
            comp,
            3,
            4.5,
            `3F sandstoneSlab + plinthBracket (${brk.style}) at (${gx},${gy})`,
          );
          expect(
            res.lum,
            `3F sandstoneSlab + plinthBracket L=${res.lum.toFixed(5)} <= 0.034`,
          ).toBeLessThanOrEqual(0.034);
          expect(
            res.lum,
            `3F sandstoneSlab + plinthBracket L=${res.lum.toFixed(5)} < wallCap (${wallCap3Lum.toFixed(5)})`,
          ).toBeLessThan(wallCap3Lum);
          expect(
            res.lum - slabLum,
            `3F sandstoneSlab + plinthBracket preserves crisp legibility deltaL >= 0.008`,
          ).toBeGreaterThanOrEqual(0.008);

          if (isPlinthAnchor) checkedAnchorBrackets += 1;
          else checkedPlainBrackets += 1;
        } else {
          expect(parsed.a, `3F recessed (${gx},${gy}) keeps wallTrimStrong@0.26`).toBeCloseTo(0.26, 3);
          const comp = blendRgb(trimStrongRgb, abyss3Rgb, parsed.a);
          const compLum = rgbLuminance(comp);
          expect(
            compLum,
            `3F recessed abyssBg + bracket (${brk.style}) L=${compLum.toFixed(5)} < wallCap`,
          ).toBeLessThan(wallCap3Lum);
          checkedRecessedBrackets += 1;
        }
      }
    }

    expect(checkedAnchorBrackets, '8x8 grid exercises raised sandstone plinth anchor brackets').toBeGreaterThanOrEqual(4);
    expect(checkedPlainBrackets, '8x8 grid exercises raised sandstone plain even brackets').toBeGreaterThanOrEqual(4);
    expect(checkedRecessedBrackets).toBe(16);
  });

  it('5. 1F brazierBorder bare headroom clears L <= 0.015, L < L(1F wallCap), and 19-FG x N/P/D/T >= 5.0:1 and renders in rooms & corridors', () => {
    const theme1 = FLOOR_THEMES[1];
    const p1 = theme1.palette;
    const wallCap1Lum = relativeLuminance(p1.wallCap);
    const borderHex = COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder;
    const borderRgb = hexToRgb(borderHex);

    const roomRec = createStyleRecorder();
    drawThemedFloorSurface(roomRec.ctx, theme1, 0, 0, 0, 0, 48, 'none');
    expect(roomRec.strokes.some((st) => st.style === borderHex), `1F room (0,0) emits brazierBorder (${borderHex})`).toBe(
      true,
    );

    for (const axis of ['horizontal', 'vertical'] as const) {
      const corrRec = createStyleRecorder();
      drawThemedFloorSurface(corrRec.ctx, theme1, 4, 3, 0, 0, 48, axis);
      expect(
        corrRec.strokes.some((st) => st.style === borderHex),
        `1F ${axis} corridor emits brazierBorder (${borderHex})`,
      ).toBe(true);
    }

    const bareRes = assertMinContrast19x4(borderRgb, 1, 5.0, `1F brazierBorder bare (${borderHex})`);
    expect(bareRes.lum, `1F brazierBorder bare L=${bareRes.lum.toFixed(5)} <= 0.015`).toBeLessThanOrEqual(0.015);
    expect(bareRes.lum, `1F brazierBorder bare L < 1F wallCap (${wallCap1Lum.toFixed(5)})`).toBeLessThan(wallCap1Lum);
  });

  it('6. 1F brazierBorder + Pass 2c ambient mote (#E2A44F@0.048), focal mote (@0.115), and inner ember core (@0.1536) clear WCAG AA + Machado P/D/T >= 4.5:1 and strict L < L(1F wallCap) anti-inversion', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const wallCap1Lum = relativeLuminance(p1.wallCap);
    const borderRgb = hexToRgb(COURTYARD_ARCHITECTURE_PIGMENTS.brazierBorder);
    const amberPrimaryRgb = hexToRgb(PALETTE.amberPrimary);
    const amberBrightRgb = hexToRgb(PALETTE.amberBright);

    // 1F Pass 2c ambient mote (#E2A44F@0.048): L <= 0.022 & 19-FG x N/P/D/T >= 4.5:1
    const ambComp = blendRgb(amberPrimaryRgb, borderRgb, 0.048);
    const ambRes = assertMinContrast19x4(ambComp, 1, 4.5, '1F brazierBorder + Pass 2c ambient mote (#E2A44F@0.048)');
    expect(ambRes.lum, `1F brazierBorder + ambient mote L=${ambRes.lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    expect(ambRes.lum, '1F brazierBorder + ambient mote L < 1F wallCap').toBeLessThan(wallCap1Lum);

    // 1F Pass 2c focal mote (#E2A44F@0.115): L < 1F wallCap & 19-FG x N/P/D/T >= 4.5:1
    const focalComp = blendRgb(amberPrimaryRgb, borderRgb, 0.115);
    const focalRes = assertMinContrast19x4(focalComp, 1, 4.5, '1F brazierBorder + Pass 2c focal mote (#E2A44F@0.115)');
    expect(focalRes.lum, `1F brazierBorder + focal mote L=${focalRes.lum.toFixed(5)} < 1F wallCap`).toBeLessThan(
      wallCap1Lum,
    );

    // 1F Pass 2c inner ember core (@0.1536, both amberPrimary & amberBright): strict L < L(1F wallCap #2B3A5C)
    const corePrimaryLum = rgbLuminance(blendRgb(amberPrimaryRgb, borderRgb, 0.1536));
    const coreBrightLum = rgbLuminance(blendRgb(amberBrightRgb, borderRgb, 0.1536));
    expect(
      corePrimaryLum,
      `1F brazierBorder + core (#E2A44F@0.1536) L=${corePrimaryLum.toFixed(5)} < 1F wallCap (${wallCap1Lum.toFixed(5)})`,
    ).toBeLessThan(wallCap1Lum);
    expect(
      coreBrightLum,
      `1F brazierBorder + bright core (amberBright@0.1536) L=${coreBrightLum.toFixed(5)} < 1F wallCap (${wallCap1Lum.toFixed(5)})`,
    ).toBeLessThan(wallCap1Lum);
  });

  it('7. preserves Tier-1 zero-churn (0 Map.set/delete) across 1F & 3F renders and passes static source-guard redlines', () => {
    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const floor of [1, 3] as const) {
        const theme = FLOOR_THEMES[floor];
        for (const axis of ['none', 'horizontal', 'vertical'] as readonly CorridorAxis[]) {
          for (const [gx, gy] of [
            [0, 0],
            [1, 0],
            [2, 0],
            [2, 2],
            [-3, -5],
          ] as const) {
            const rec = createStyleRecorder();
            drawThemedFloorSurface(rec.ctx, theme, gx, gy, 0, 0, 48, axis);
          }
        }
      }
      expect(withAlpha(FLOOR_THEMES[3].palette.wallTrimStrong, 0.12)).toMatch(/^rgba\(/);
      expect(setSpy, '1F & 3F renders trigger 0 Tier-2 Map.set writes').toHaveBeenCalledTimes(0);
      expect(delSpy, '1F & 3F renders trigger 0 Tier-2 Map.delete evictions').toHaveBeenCalledTimes(0);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    const shadowToken = 'shadow' + 'Blur';
    const alphaToken = 'global' + 'Alpha';
    const tsIgnoreToken = '@' + 'ts-ignore';
    const tsExpectToken = '@' + 'ts-expect-error';
    const eslintDisableToken = 'eslint-' + 'disable';
    const postfixBangRe = new RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');
    const forbiddenTerms = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];

    for (const relPath of [
      'src/render/floorThemes.ts',
      'tests/world-audit-55-stacked-photometry.test.ts',
    ] as const) {
      const src = fs.readFileSync(path.resolve(relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src.includes(shadowToken), `${relPath}: 0 shadow blur token`).toBe(false);
      expect(src.includes(alphaToken), `${relPath}: 0 raw alpha token`).toBe(false);
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `${relPath}: 0 any`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath}: 0 ts-ign`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath}: 0 ts-exp`).toBe(false);
      expect(src.includes(eslintDisableToken), `${relPath}: 0 lint-disable`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `${relPath}: 0 postfix bang`).toBe(false);
      const lower = src.toLowerCase();
      for (const term of forbiddenTerms) {
        expect(lower.includes(term), `${relPath}: 0 forbidden terminology`).toBe(false);
      }
    }
  });
});
