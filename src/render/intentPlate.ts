/**
 * Procedural Canvas2D Primary Foe Intent Strip Compaction & Fit Helpers.
 * Lives in `src/render/` (`render-fx` chunk) so `ExploreScene.ts` stays well below
 * the 450 kB entry-chunk budget while preserving `BATTLE_FIXED_ANCHORS.foePrimaryPlate`
 * (`268×90`) geometry and 100% VFX callout SHA-256 parity.
 */

export type IntentPlateKind =
  | 'attack'
  | 'snipe'
  | 'sweep'
  | 'shield'
  | 'heal'
  | 'debuff'
  | 'charge';

export interface IntentVisual {
  readonly fill: string;
  readonly border: string;
  readonly textColor: string;
  readonly plateText: string;
  readonly compactPlateText: string;
  readonly ultraCompactPlateText: string;
  readonly miniText: string;
}

export function buildCompactIntentPlateTiers(
  plateText: string,
  kind: IntentPlateKind,
): { readonly compactPlateText: string; readonly ultraCompactPlateText: string } {
  const safeText = typeof plateText === 'string' ? plateText : '';
  let compact = safeText
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s+\(/g, '(')
    .replace(/\s*，\s*/g, ', ')
    .replace(/本回合无直伤/g, '无直伤')
    .replace(/\(后排60%\)/g, '(后60%)')
    .replace(/袭后排\(转前锋\)/g, '袭后→前锋')
    .replace(/ · 预计 (\d+) 伤/g, ' 预计$1伤')
    .replace(/ · 本回合释放/g, ' · 本回释放')
    .replace(/\(剩余 (\d+) 回合\)/g, '(余$1回)');

  if (kind === 'shield') {
    compact = compact
      .replace(/\(自身 \+(\d+),\s*(?=[^\s无)])/g, '(+$1盾/')
      .replace(/\(自身 \+(\d+)/g, '(+$1盾')
      .replace(/\(全体 \+(\d+),\s*(?=[^\s无)])/g, '(全体+$1盾/')
      .replace(/\(全体 \+(\d+)/g, '(全体+$1盾')
      .replace(/\(自身 盾\+/g, '(盾+')
      .replace(/\(全体 盾\+/g, '(全盾+');
  } else if (kind === 'heal') {
    compact = compact
      .replace(/\(自身 \+(\d+),\s*(?=[^\s无)])/g, '(+$1血/')
      .replace(/\(自身 \+(\d+)/g, '(+$1血')
      .replace(/\(全体 \+(\d+),\s*(?=[^\s无)])/g, '(全体+$1/')
      .replace(/\(全体 \+(\d+)/g, '(全体+$1')
      .replace(/\(自身 回\+/g, '(回+')
      .replace(/\(全体 回\+/g, '(全回+');
  } else if (kind === 'debuff') {
    compact = compact
      .replace(/\(自身增益,\s*(?=[^\s无)])/g, '(增益/')
      .replace(/\(自身增益/g, '(增益')
      .replace(/自身盾\+/g, '盾+')
      .replace(/自身回\+/g, '回+');
  }

  compact = compact.replace(/,\s*(?=[+-]\d)/g, '/').replace(/\s{2,}/g, ' ').trim();

  const ultra = compact
    .replace(/^([■+◆▲▶])\s+/, '$1')
    .replace(/\s*·\s*/g, '·')
    .replace(/\s*,\s*/g, ',')
    .replace(/\(×(\d+)\)/g, '×$1')
    .replace(/\(全体\s+回\+(\d+)\/盾\+(\d+)/g, '(全回$1/盾$2')
    .replace(/\(全体\s+盾\+(\d+)\/回\+(\d+)/g, '(全盾$1/回$2')
    .replace(/回\+(\d+)\/盾\+(\d+)/g, '回$1/盾$2')
    .replace(/盾\+(\d+)\/回\+(\d+)/g, '盾$1/回$2')
    .replace(/回复叠盾·/g, '回盾·')
    .replace(/叠盾回复·/g, '盾回·')
    .replace(/预计(\d+)伤/g, '$1伤')
    .replace(/无直伤/g, '无伤');

  return { compactPlateText: compact, ultraCompactPlateText: ultra };
}

export function resolveFittingPrimaryPlateText(
  measureWidth: (text: string) => number,
  visual: IntentVisual,
  maxWidth: number,
): string {
  if (measureWidth(visual.plateText) <= maxWidth) {
    return visual.plateText;
  }
  if (measureWidth(visual.compactPlateText) <= maxWidth) {
    return visual.compactPlateText;
  }
  const ultraW = measureWidth(visual.ultraCompactPlateText);
  if (ultraW <= maxWidth) {
    return visual.ultraCompactPlateText;
  }
  const trimmedMini = typeof visual.miniText === 'string' ? visual.miniText.trim() : '';
  if (trimmedMini.length > 0) {
    const miniW = measureWidth(trimmedMini);
    if (miniW > 0 && miniW < ultraW) {
      return trimmedMini;
    }
  }
  return visual.ultraCompactPlateText;
}
