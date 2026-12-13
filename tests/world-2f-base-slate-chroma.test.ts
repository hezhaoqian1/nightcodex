import { describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  getFloorMinimapPalette,
  type FloorNumber,
} from '../src/render/floorThemes';
import {
  PALETTE,
  contrastRatio,
  hexToRgb,
  relativeLuminance,
  withAlpha,
} from '../src/render/palette';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  EXPLORED_WALL_FOG_ALPHA,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
} from '../src/render/tiles';

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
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

const CVD_MODES: readonly (readonly [string, Matrix3x3])[] = [
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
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

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function blendHex(fgHex: string, bgHex: string, alpha: number): Rgb {
  return blendRgb(hexToRgb(fgHex), hexToRgb(bgHex), alpha);
}

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function cvdContrastRatio(hexA: string, hexB: string, m: Matrix3x3): number {
  return lumContrastRatio(cvdLuminance(hexToRgb(hexA), m), cvdLuminance(hexToRgb(hexB), m));
}

function rgbDist(hexA: string, hexB: string): number {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function hexToHsv(hex: string): { readonly hue: number; readonly satPct: number } {
  const { r, g, b } = hexToRgb(hex);
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  let hue = 0;
  if (d > 0) {
    if (mx === r) {
      hue = ((g - b) / d) % 6;
    } else if (mx === g) {
      hue = (b - r) / d + 2;
    } else {
      hue = (r - g) / d + 4;
    }
    hue *= 60;
    if (hue < 0) {
      hue += 360;
    }
  }
  const satPct = mx === 0 ? 0 : (d / mx) * 100;
  return { hue, satPct };
}

function circularHueGap(h1: number, h2: number): number {
  const raw = Math.abs(h1 - h2) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function hexToLab(hex: string): { readonly L: number; readonly a: number; readonly b: number } {
  const { r, g, b } = hexToRgb(hex);
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const fy = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const fz = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

function deltaE(hexA: string, hexB: string): number {
  const a = hexToLab(hexA);
  const b = hexToLab(hexB);
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

describe('[Commit 181] 2F「残碑回廊」Ancient Moss-Celadon Limestone Base Palette & Minimap Chroma', () => {
  it('1. upgrades 2F base masonry out of near-monochrome grey into refined ancient moss-celadon limestone (G > R > B, H in [80°, 115°], S >= 35%)', () => {
    const p2 = FLOOR_THEMES[2].palette;

    // Must no longer be the legacy flat monochrome neutral grey ramp
    expect(p2.floorBase).not.toBe('#111112');
    expect(p2.floorWash).not.toBe('#1B1D20');
    expect(p2.wallFace).not.toBe('#212427');
    expect(p2.wallCap).not.toBe('#393B3F');

    const baseMasonryTokens = [
      ['abyssBg', p2.abyssBg],
      ['wallShadowInk', p2.wallShadowInk],
      ['crackInk', p2.crackInk],
      ['floorBase', p2.floorBase],
      ['floorWash', p2.floorWash],
      ['wallFace', p2.wallFace],
      ['wallCap', p2.wallCap],
    ] as const;

    for (const [name, hex] of baseMasonryTokens) {
      const rgb = hexToRgb(hex);
      const { hue, satPct } = hexToHsv(hex);
      expect(rgb.g, `2F ${name} (${hex}) must maintain moss-celadon ordering G > R`).toBeGreaterThan(rgb.r);
      expect(rgb.r, `2F ${name} (${hex}) must maintain moss-celadon ordering R > B`).toBeGreaterThan(rgb.b);
      expect(hue, `2F ${name} (${hex}) hue=${hue.toFixed(1)}° >= 80°`).toBeGreaterThanOrEqual(80);
      expect(hue, `2F ${name} (${hex}) hue=${hue.toFixed(1)}° <= 115°`).toBeLessThanOrEqual(115);
      expect(satPct, `2F ${name} (${hex}) S=${satPct.toFixed(1)}% >= 35%`).toBeGreaterThanOrEqual(35);
      expect(satPct, `2F ${name} (${hex}) S=${satPct.toFixed(1)}% <= 55% (refined ancient stone, never neon)`).toBeLessThanOrEqual(55);
    }

    // Interior mortar bevel stays restrained cool slate; coping trim & moonlit rim stay cool weathered silver-sage
    expect(relativeLuminance(p2.wallTrimSubtle)).toBeLessThanOrEqual(0.09);

    const strongHsv = hexToHsv(p2.wallTrimStrong);
    expect(strongHsv.hue).toBeGreaterThanOrEqual(100);
    expect(strongHsv.hue).toBeLessThanOrEqual(128);
    expect(strongHsv.satPct).toBeGreaterThanOrEqual(10);
    expect(strongHsv.satPct).toBeLessThanOrEqual(24);

    const rimHsv = hexToHsv(p2.wallRimColor);
    expect(rimHsv.hue).toBeGreaterThanOrEqual(100);
    expect(rimHsv.hue).toBeLessThanOrEqual(128);
    expect(rimHsv.satPct).toBeGreaterThanOrEqual(5);
    expect(rimHsv.satPct).toBeLessThanOrEqual(15);
  });

  it('2. achieves unmistakable 5-floor color-wheel hue separation and CIE Lab ΔE distinctiveness against 1F Indigo, 3F Umber, 4F Abyss-Teal, and 5F Amethyst', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const otherFloors: readonly Exclude<FloorNumber, 2>[] = [1, 3, 4, 5];

    const h2Cap = hexToHsv(p2.wallCap).hue;
    const h2Face = hexToHsv(p2.wallFace).hue;
    const h2Wash = hexToHsv(p2.floorWash).hue;

    // 2F moss-celadon fills the unoccupied ~83°-107° hue sector between 3F (~26°) and 4F (~171°)
    expect(circularHueGap(h2Cap, hexToHsv(FLOOR_THEMES[1].palette.wallCap).hue)).toBeGreaterThanOrEqual(115);
    expect(circularHueGap(h2Cap, hexToHsv(FLOOR_THEMES[3].palette.wallCap).hue)).toBeGreaterThanOrEqual(50);
    expect(circularHueGap(h2Cap, hexToHsv(FLOOR_THEMES[4].palette.wallCap).hue)).toBeGreaterThanOrEqual(80);
    expect(circularHueGap(h2Cap, hexToHsv(FLOOR_THEMES[5].palette.wallCap).hue)).toBeGreaterThanOrEqual(150);

    expect(circularHueGap(h2Face, hexToHsv(FLOOR_THEMES[1].palette.wallFace).hue)).toBeGreaterThanOrEqual(110);
    expect(circularHueGap(h2Face, hexToHsv(FLOOR_THEMES[4].palette.wallFace).hue)).toBeGreaterThanOrEqual(65);
    expect(circularHueGap(h2Wash, hexToHsv(FLOOR_THEMES[1].palette.floorWash).hue)).toBeGreaterThanOrEqual(110);
    expect(circularHueGap(h2Wash, hexToHsv(FLOOR_THEMES[4].palette.floorWash).hue)).toBeGreaterThanOrEqual(60);

    // Pairwise CIE Lab ΔE & Euclidean RGB separation against all 4 other floors
    for (const f of otherFloors) {
      const pf = FLOOR_THEMES[f].palette;
      const capDe = deltaE(p2.wallCap, pf.wallCap);
      const faceDe = deltaE(p2.wallFace, pf.wallFace);
      const washDe = deltaE(p2.floorWash, pf.floorWash);

      expect(capDe, `2F vs ${f}F wallCap Lab ΔE=${capDe.toFixed(2)} >= 14.5`).toBeGreaterThanOrEqual(14.5);
      expect(rgbDist(p2.wallCap, pf.wallCap), `2F vs ${f}F wallCap rgbDist >= 22`).toBeGreaterThanOrEqual(22);
      expect(rgbDist(p2.wallFace, pf.wallFace), `2F vs ${f}F wallFace rgbDist >= 14`).toBeGreaterThanOrEqual(14);
      expect(rgbDist(p2.floorBase, pf.floorBase), `2F vs ${f}F floorBase rgbDist >= 12`).toBeGreaterThanOrEqual(12);
      expect(rgbDist(p2.wallRimColor, pf.wallRimColor), `2F vs ${f}F wallRim rgbDist >= 20`).toBeGreaterThanOrEqual(20);

      if (f === 1 || f === 5) {
        expect(capDe, `2F vs ${f}F wallCap Lab ΔE >= 35`).toBeGreaterThanOrEqual(35);
        expect(faceDe, `2F vs ${f}F wallFace Lab ΔE >= 24`).toBeGreaterThanOrEqual(24);
        expect(washDe, `2F vs ${f}F floorWash Lab ΔE >= 24`).toBeGreaterThanOrEqual(24);
      }
    }
  });

  it('3. satisfies strict 2F photometry, 2.5D hierarchy, coping/rim contrast, and 19-token Normal + Machado P/D/T >= 4.5:1 across bare surfaces and worst-case 3-layer mist stacks', () => {
    const p2 = FLOOR_THEMES[2].palette;

    const lAbyss = relativeLuminance(p2.abyssBg);
    const lShadow = relativeLuminance(p2.wallShadowInk);
    const lBase = relativeLuminance(p2.floorBase);
    const lWash = relativeLuminance(p2.floorWash);
    const lFace = relativeLuminance(p2.wallFace);
    const lCap = relativeLuminance(p2.wallCap);

    // Monotonic dark-ground & 2.5D coping bounds
    expect(lAbyss).toBeLessThan(lShadow);
    expect(lShadow).toBeLessThan(lBase);
    expect(lShadow / lBase).toBeGreaterThanOrEqual(0.6);
    expect(lShadow / lBase).toBeLessThanOrEqual(0.85);
    expect(lBase).toBeLessThan(0.015);
    expect(lWash).toBeGreaterThan(lBase);
    expect(lFace).toBeLessThanOrEqual(0.022);
    expect(lFace - lWash).toBeGreaterThanOrEqual(0.002);
    expect(lCap).toBeGreaterThanOrEqual(0.039);
    expect(lCap).toBeLessThanOrEqual(0.044);
    expect(contrastRatio(p2.wallCap, p2.floorBase)).toBeGreaterThanOrEqual(1.5);
    expect(contrastRatio(p2.wallCap, p2.wallFace)).toBeGreaterThanOrEqual(1.38);
    expect(contrastRatio(p2.wallFace, p2.floorBase)).toBeGreaterThanOrEqual(1.2);
    expect(rgbDist(p2.floorBase, p2.abyssBg)).toBeGreaterThanOrEqual(16);

    // wallTrimStrong (>= 3.0:1 vs wallCap raw + @0.96/@0.94 & all dark grounds) and wallRimColor (>= 4.0 vs wallCap, >= 6.0 vs floorBase)
    expect(relativeLuminance(p2.wallTrimStrong)).toBeLessThan(relativeLuminance(p2.wallRimColor));
    expect(contrastRatio(p2.wallRimColor, p2.wallCap)).toBeGreaterThanOrEqual(4.0);
    expect(contrastRatio(p2.wallRimColor, p2.floorBase)).toBeGreaterThanOrEqual(6.0);

    const capRgb = hexToRgb(p2.wallCap);
    for (const alpha of [1.0, 0.96, 0.94] as const) {
      const comp = blendHex(p2.wallTrimStrong, p2.wallCap, alpha);
      expect(lumContrastRatio(rgbLuminance(comp), lCap), `wallTrimStrong@${alpha} vs wallCap [Normal]`).toBeGreaterThanOrEqual(3.0);
      for (const [modeName, matrix] of CVD_MODES) {
        expect(
          lumContrastRatio(cvdLuminance(comp, matrix), cvdLuminance(capRgb, matrix)),
          `wallTrimStrong@${alpha} vs wallCap [${modeName}]`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }

    // Explored rim (0.56 over explored wallCap) clears >= 3.0:1 in Normal + Machado P/D/T
    for (const fogAlpha of [EXPLORED_FLOOR_FOG_ALPHA, EXPLORED_WALL_FOG_ALPHA] as const) {
      const expCap = blendHex(p2.abyssBg, p2.wallCap, fogAlpha);
      const rimOver = blendRgb(hexToRgb(p2.wallRimColor), expCap, 0.56);
      expect(lumContrastRatio(rgbLuminance(rimOver), rgbLuminance(expCap))).toBeGreaterThanOrEqual(3.0);
      for (const [modeName, matrix] of CVD_MODES) {
        expect(
          lumContrastRatio(cvdLuminance(rimOver, matrix), cvdLuminance(expCap, matrix)),
          `explored rim (fog=${fogAlpha}) [${modeName}]`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }

    // 19 foreground tokens >= 4.5:1 across Normal + Machado P/D/T on bare surfaces + worst-case 3-layer 2F stack
    const all19Fg: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ['clanCorrode', PALETTE.clanCorrode],
      ['clanEcho', PALETTE.clanEcho],
      ['clanEmber', PALETTE.clanEmber],
      ['wallRimColor', p2.wallRimColor],
      ['elMetal', PALETTE.elMetal],
      ['elWood', PALETTE.elWood],
      ['elWater', PALETTE.elWater],
      ['elFire', PALETTE.elFire],
      ['elEarth', PALETTE.elEarth],
    ];

    const fwRgb = hexToRgb(p2.floorWash);
    const sideLichenRgb = blendRgb(hexToRgb(p2.accentMid), hexToRgb(p2.floorBase), 0.12);
    const build3LayerStacks = (base: Rgb): readonly [Rgb, Rgb] => {
      const mistA = blendRgb(hexToRgb(STELE_MIST_RIBBON_PIGMENT), base, 0.065);
      const mistAB = blendRgb(hexToRgb(STELE_MIST_FILAMENT_PIGMENT), mistA, 0.016);
      // Real unlit brazier outer halo peak alpha in src/render/tiles.ts: 0.01 + 0.014 = 0.024
      const mistPlusUnlit = blendRgb(hexToRgb(p2.accentMid), mistAB, 0.024);
      const mistVigMid = blendRgb(hexToRgb(p2.accentMid), mistPlusUnlit, 0.035);
      const mistVigDark = blendRgb(hexToRgb(p2.accentDark), mistPlusUnlit, 0.12);
      return [mistVigMid, mistVigDark];
    };
    const [mistVigMid, mistVigDark] = build3LayerStacks(fwRgb);
    const [lichenMistVigMid, lichenMistVigDark] = build3LayerStacks(sideLichenRgb);

    const surfaces: readonly (readonly [string, Rgb])[] = [
      ['abyssBg', hexToRgb(p2.abyssBg)],
      ['floorBase', hexToRgb(p2.floorBase)],
      ['floorWash', fwRgb],
      ['sideLichen', sideLichenRgb],
      ['wallFace', hexToRgb(p2.wallFace)],
      ['3layer:floorWash+mist+unlit(0.024)+vigMid', mistVigMid],
      ['3layer:floorWash+mist+unlit(0.024)+vigDark', mistVigDark],
      ['3layer:sideLichen+mist+unlit(0.024)+vigMid', lichenMistVigMid],
      ['3layer:sideLichen+mist+unlit(0.024)+vigDark', lichenMistVigDark],
    ];

    for (const [surfName, bgRgb] of surfaces) {
      const bgLum = rgbLuminance(bgRgb);
      expect(bgLum, `${surfName} luminance <= 0.024`).toBeLessThanOrEqual(0.024);
      for (const [fgName, fgHex] of all19Fg) {
        const fgRgb = hexToRgb(fgHex);
        expect(
          lumContrastRatio(rgbLuminance(fgRgb), bgLum),
          `${surfName} vs ${fgName} [Normal] >= 4.5`,
        ).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of CVD_MODES) {
          expect(
            lumContrastRatio(cvdLuminance(fgRgb, matrix), cvdLuminance(bgRgb, matrix)),
            `${surfName} vs ${fgName} [${modeName}] >= 4.5`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    for (const [modeName, matrix] of CVD_MODES) {
      expect(cvdContrastRatio(p2.wallRimColor, p2.wallCap, matrix), `wallRim vs wallCap [${modeName}]`).toBeGreaterThanOrEqual(4.0);
    }
  });

  it('4. harmonizes 2F minimap cells into moss-celadon limestone with >= 1.25 lantern separation, >= 3.0 foeOchre & explored rim across Normal + Machado P/D/T', () => {
    const m2 = getFloorMinimapPalette(2);
    const p2 = FLOOR_THEMES[2].palette;

    // Must no longer be the legacy neutral grey minimap cells
    expect(m2.floorExplored).not.toBe('#1B1E22');
    expect(m2.floorVisible).not.toBe('#25292E');
    expect(m2.wallExplored).not.toBe('#393D43');
    expect(m2.wallVisible).not.toBe('#4A4E56');

    for (const [name, hex] of [
      ['floorExplored', m2.floorExplored],
      ['floorVisible', m2.floorVisible],
      ['wallExplored', m2.wallExplored],
      ['wallVisible', m2.wallVisible],
    ] as const) {
      const rgb = hexToRgb(hex);
      const { hue, satPct } = hexToHsv(hex);
      expect(rgb.g, `2F minimap ${name} (${hex}) G > R`).toBeGreaterThan(rgb.r);
      expect(rgb.r, `2F minimap ${name} (${hex}) R > B`).toBeGreaterThan(rgb.b);
      expect(hue, `2F minimap ${name} (${hex}) H in [85°, 115°]`).toBeGreaterThanOrEqual(85);
      expect(hue, `2F minimap ${name} (${hex}) H in [85°, 115°]`).toBeLessThanOrEqual(115);
      expect(satPct, `2F minimap ${name} (${hex}) S >= 28%`).toBeGreaterThanOrEqual(28);
    }

    const bgRgb = hexToRgb(m2.bg);
    const feRgb = hexToRgb(m2.floorExplored);
    const fvRgb = hexToRgb(m2.floorVisible);
    const weRgb = hexToRgb(m2.wallExplored);
    const wvRgb = hexToRgb(m2.wallVisible);
    const lanternRgb = blendRgb(hexToRgb(p2.lanternCorePrimary), fvRgb, 0.14);
    const foeRgb = hexToRgb(PALETTE.foeOchre);
    const dangerRgb = hexToRgb(PALETTE.dangerCoral);
    const amberBrightRgb = hexToRgb(PALETTE.amberBright);
    const jadeBrightRgb = hexToRgb(PALETTE.jadeBright);
    const rimRgb = hexToRgb(m2.wallRim);
    const rimOnWall = blendRgb(rimRgb, weRgb, 0.72);
    const rimOnFloor = blendRgb(rimRgb, feRgb, 0.72);

    const checkMode = (label: string, lumOf: (rgb: Rgb) => number): void => {
      const lBg = lumOf(bgRgb);
      const lFe = lumOf(feRgb);
      const lFv = lumOf(fvRgb);
      const lLan = lumOf(lanternRgb);
      const lWe = lumOf(weRgb);
      const lWv = lumOf(wvRgb);
      const lFoe = lumOf(foeRgb);

      expect(lBg, `${label}: bg < floorExplored`).toBeLessThan(lFe);
      expect(lFe, `${label}: floorExplored < floorVisible`).toBeLessThan(lFv);
      expect(lFv, `${label}: floorVisible < floorLantern`).toBeLessThan(lLan);
      expect(lLan, `${label}: floorLantern < wallExplored`).toBeLessThan(lWe);
      expect(lWe, `${label}: wallExplored < wallVisible`).toBeLessThan(lWv);
      expect(lumContrastRatio(lFe, lBg), `${label}: CR(fe,bg) >= 1.18`).toBeGreaterThanOrEqual(1.18);
      expect(lumContrastRatio(lWv, lLan), `${label}: CR(wv,lantern) >= 1.25`).toBeGreaterThanOrEqual(1.25);
      expect(lumContrastRatio(lLan, lFv), `${label}: CR(lantern,fv) >= 1.25`).toBeGreaterThanOrEqual(1.25);
      expect(lumContrastRatio(lFoe, lLan), `${label}: CR(foeOchre,lantern) >= 3.0`).toBeGreaterThanOrEqual(3.0);
      expect(lumContrastRatio(lumOf(amberBrightRgb), lWv), `${label}: CR(amberBright,wallVisible) >= 4.5`).toBeGreaterThanOrEqual(4.5);
      expect(lumContrastRatio(lumOf(jadeBrightRgb), lWv), `${label}: CR(jadeBright,wallVisible) >= 4.5`).toBeGreaterThanOrEqual(4.5);
      if (label === 'Normal' || label === 'Deuteranopia') {
        expect(lumContrastRatio(lFoe, lWv), `${label}: CR(foeOchre,wallVisible) >= 3.0`).toBeGreaterThanOrEqual(3.0);
      }
      if (label === 'Normal') {
        expect(lumContrastRatio(lumOf(dangerRgb), lWv), `${label}: CR(dangerCoral,wallVisible) >= 3.3`).toBeGreaterThanOrEqual(3.3);
      }
      expect(lumContrastRatio(lumOf(rimOnWall), lWe), `${label}: CR(rimOnWall,we) >= 3.0`).toBeGreaterThanOrEqual(3.0);
      expect(lumContrastRatio(lumOf(rimOnFloor), lWe), `${label}: CR(rimOnFloor,we) >= 3.0`).toBeGreaterThanOrEqual(3.0);
    };

    checkMode('Normal', rgbLuminance);
    for (const [modeName, matrix] of CVD_MODES) {
      checkMode(modeName, (rgb) => cvdLuminance(rgb, matrix));
    }
  });

  it('5. leaves Floors 1/3/4/5 untouched and Tier-1 pre-registers all 14 updated 2F hexes with zero Tier-2 LRU churn', () => {
    expect(FLOOR_THEMES[1].palette.wallCap).toBe(PALETTE.inkWash);
    expect(FLOOR_THEMES[3].palette.wallCap).toBe('#48372A');
    expect(FLOOR_THEMES[4].palette.wallCap).toBe('#1F413C');
    expect(FLOOR_THEMES[5].palette.wallCap).toBe('#433358');

    const p2 = FLOOR_THEMES[2].palette;
    const m2 = getFloorMinimapPalette(2);
    const all14UpdatedHexes = [
      p2.abyssBg,
      p2.abyssGlint,
      p2.floorBase,
      p2.floorWash,
      p2.wallFace,
      p2.wallCap,
      p2.wallShadowInk,
      p2.wallTrimStrong,
      p2.wallRimColor,
      p2.crackInk,
      m2.floorExplored,
      m2.floorVisible,
      m2.wallExplored,
      m2.wallVisible,
    ] as const;

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const hex of all14UpdatedHexes) {
        const { r, g, b } = hexToRgb(hex);
        expect(withAlpha(hex, 0.371)).toBe(`rgba(${r}, ${g}, ${b}, 0.371)`);
      }
      expect(mapSetSpy, 'all 14 updated 2F hexes must hit Tier-1 PALETTE_ALPHA_TABLES with 0 Map.set LRU writes').toHaveBeenCalledTimes(0);
      expect(mapDelSpy, 'all 14 updated 2F hexes must trigger 0 Map.delete LRU evictions').toHaveBeenCalledTimes(0);
    } finally {
      mapSetSpy.mockRestore();
      mapDelSpy.mockRestore();
    }
  });
});
