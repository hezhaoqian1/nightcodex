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
  readonly tacticalPlateText: string;
  readonly miniText: string;
}

interface PrimaryPlateFitCacheEntry {
  maxWidth: number;
  font: string;
  measureWidth: unknown;
  host: unknown;
  text: string;
}

const PRIMARY_PLATE_FIT_CACHE = new WeakMap<
  CanvasRenderingContext2D,
  WeakMap<IntentVisual, PrimaryPlateFitCacheEntry>
>();

const MAX_INTENT_PLATE_RAW_SCAN = 2048;
const MAX_INTENT_PLATE_LEN = 512;

function isWhitespaceCode(code: number): boolean {
  return (
    code === 32 ||
    code === 9 ||
    code === 10 ||
    code === 13 ||
    code === 12 ||
    code === 11 ||
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/**
 * Core [R160-3][P1]: Linear O(N) whitespace normalization + bounded length cap
 * preventing O(N^2) regex backtracking on pathological whitespace or huge strings.
 */
function normalizeIntentPlateInput(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    return '';
  }
  // R69-B9O ([R169-3]): Bound scan strictly to MAX_INTENT_PLATE_RAW_SCAN BEFORE trimming so 1MB whitespace-padded strings stay O(1).
  const scanLen = Math.min(raw.length, MAX_INTENT_PLATE_RAW_SCAN);
  let out = '';
  let prevSpace = false;
  for (let i = 0; i < scanLen && out.length < MAX_INTENT_PLATE_LEN; i += 1) {
    const code = raw.charCodeAt(i);
    if (isWhitespaceCode(code)) {
      if (!prevSpace && out.length > 0) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      if (out.length + 2 > MAX_INTENT_PLATE_LEN) {
        break;
      }
      if (i + 1 < scanLen) {
        out += raw[i]! + raw[i + 1]!;
        i += 1;
      } else {
        break;
      }
    } else {
      out += raw[i]!;
    }
    prevSpace = false;
  }
  return out.endsWith(' ') ? out.slice(0, -1) : out;
}

export function releaseIntentPlateContextCache(
  ctx: CanvasRenderingContext2D | null | undefined,
): void {
  if (ctx != null && typeof ctx === 'object') {
    PRIMARY_PLATE_FIT_CACHE.delete(ctx);
  }
}

function buildTacticalIntentPlateText(ultra: string, kind: IntentPlateKind): string {
  if (kind === 'shield' || kind === 'heal') {
    const m = /^([■+])(先手·)?(盾回|回盾|叠盾|回复)·[^(]+\(([^)]+)\)$/.exec(ultra);
    if (m !== null) {
      const glyph = m[1] ?? '';
      const first = m[2] ?? '';
      const verb = m[3] ?? '';
      let inner = (m[4] ?? '').replace(/,无伤$/, '');
      if (inner.length === 0) {
        inner = m[4] ?? '';
      }
      if (kind === 'shield') {
        inner = inner.replace(/全体\+(\d+)盾/g, '全盾+$1');
      } else {
        inner = inner
          .replace(/全体\+(\d+)血/g, '全回+$1')
          .replace(/全体\+(\d+)/g, '全回+$1');
      }
      return /[盾回血]/.test(inner)
        ? `${glyph}${first}${inner}`
        : `${glyph}${first}${verb}·${inner}`;
    }
  } else if (kind === 'debuff') {
    const m = /^(◆)(先手·)?(削弱|蓄势)·[^(]+\(([^)]+)\)$/.exec(ultra);
    if (m !== null) {
      const glyph = m[1] ?? '';
      const first = m[2] ?? '';
      const verb = m[3] ?? '';
      let inner = (m[4] ?? '').replace(/,无伤$/, '');
      if (inner.length === 0) {
        inner = m[4] ?? '';
      }
      return `${glyph}${first}${verb}·${inner}`;
    }
  } else if (kind === 'charge') {
    const m = /^(▲)(先手·)?蓄力中·[^(]+\(([^)]+)\)$/.exec(ultra);
    if (m !== null) {
      const glyph = m[1] ?? '';
      const first = m[2] ?? '';
      const inner = (m[3] ?? '')
        .replace(/本回(?:合)?释放/g, '本回释')
        .replace(/剩余 ?(\d+) ?回合/g, '余$1回');
      return `${glyph}${first}蓄力·${inner}`;
    }
  }

  return ultra
    .replace(/·本回(?:合)?释放/g, '·本回释')
    .replace(/本回(?:合)?释放/g, '·本回释'.slice(1))
    .replace(
      / ?· ?(?:剩余 ?(\d+) ?回合|余(\d+)回)/g,
      (_m, a: string | undefined, b: string | undefined) => `·余${a ?? b ?? ''}回`,
    )
    .replace(/群攻穿盾 ?/g, '穿群')
    .replace(/群攻 ?/g, '群')
    .replace(/袭后排/g, '袭后')
    .replace(/\(后60%\)/g, '后60%')
    .replace(/·(?=[+-]\d)/g, '')
    .replace(/先手·(?=穿群|群|袭后|前锋)/g, '先手')
    .replace(/(穿群|群|袭后(?:\[\d+\])?(?:穿盾)?|前锋) (?=\d)/g, '$1')
    .replace(/,无伤(?=\)|$)/g, '')
    .trim();
}

export function buildCompactIntentPlateTiers(
  plateText: string,
  kind: IntentPlateKind,
): {
  readonly compactPlateText: string;
  readonly ultraCompactPlateText: string;
  readonly tacticalPlateText: string;
} {
  const safeText = normalizeIntentPlateInput(plateText);
  if (safeText.length === 0) {
    return {
      compactPlateText: '',
      ultraCompactPlateText: '',
      tacticalPlateText: '',
    };
  }
  let compact = safeText
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/ \(/g, '(')
    .replace(/ ?， ?/g, ', ')
    .replace(/本回合无直伤/g, '无直伤')
    .replace(/\(后排60%\)/g, '(后60%)')
    .replace(/袭后排\(转前锋\)/g, '袭后→前锋')
    .replace(/ · 预计 (\d+) 伤/g, ' 预计$1伤')
    .replace(/ · 本回合释放/g, ' · 本回释放')
    .replace(/ ?· ?剩余 ?(\d+) ?回合/g, ' · 余$1回')
    .replace(/\(剩余 (\d+) 回合\)/g, '(余$1回)');

  if (kind === 'shield') {
    compact = compact
      .replace(/\(自身 \+(\d+), ?(?=[^\s无)])/g, '(+$1盾/')
      .replace(/\(自身 \+(\d+)/g, '(+$1盾')
      .replace(/\(全体 \+(\d+), ?(?=[^\s无)])/g, '(全体+$1盾/')
      .replace(/\(全体 \+(\d+)/g, '(全体+$1盾')
      .replace(/\(自身 盾\+/g, '(盾+')
      .replace(/\(全体 盾\+/g, '(全盾+');
  } else if (kind === 'heal') {
    compact = compact
      .replace(/\(自身 \+(\d+), ?(?=[^\s无)])/g, '(+$1血/')
      .replace(/\(自身 \+(\d+)/g, '(+$1血')
      .replace(/\(全体 \+(\d+), ?(?=[^\s无)])/g, '(全体+$1/')
      .replace(/\(全体 \+(\d+)/g, '(全体+$1')
      .replace(/\(自身 回\+/g, '(回+')
      .replace(/\(全体 回\+/g, '(全回+');
  } else if (kind === 'debuff') {
    compact = compact
      .replace(/\(自身增益, ?(?=[^\s无)])/g, '(增益/')
      .replace(/\(自身增益/g, '(增益')
      .replace(/自身盾\+/g, '盾+')
      .replace(/自身回\+/g, '回+');
  }

  compact = compact.replace(/, ?(?=[+-]\d)/g, '/').trim();

  const ultra = compact
    .replace(/^([■+◆▲▶]) /, '$1')
    .replace(/ ?· ?/g, '·')
    .replace(/ ?, ?/g, ',')
    .replace(/\(×(\d+)\)/g, '×$1')
    .replace(/\(全体 回\+(\d+)\/盾\+(\d+)/g, '(全回$1/盾$2')
    .replace(/\(全体 盾\+(\d+)\/回\+(\d+)/g, '(全盾$1/回$2')
    .replace(/回\+(\d+)\/盾\+(\d+)/g, '回$1/盾$2')
    .replace(/盾\+(\d+)\/回\+(\d+)/g, '盾$1/回$2')
    .replace(/回复叠盾·/g, '回盾·')
    .replace(/叠盾回复·/g, '盾回·')
    .replace(/预计(\d+)伤/g, '$1伤')
    .replace(/无直伤/g, '无伤');

  const tacticalPlateText = buildTacticalIntentPlateText(ultra, kind);

  return {
    compactPlateText: compact,
    ultraCompactPlateText: ultra,
    tacticalPlateText,
  };
}

function clampSliceEnd(text: string, end: number): number {
  if (end <= 0) {
    return 0;
  }
  if (end >= text.length) {
    return text.length;
  }
  const prevCode = text.charCodeAt(end - 1);
  if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
    return end - 1;
  }
  return end;
}

function truncateTextWithHost<THost, TCtx>(
  host: THost,
  ctx: TCtx,
  measureWidth: (host: THost, ctx: TCtx, text: string) => number,
  text: string,
  maxWidth: number,
  preserveReleaseTail: boolean,
  preserveCountdownTail: boolean,
): string {
  if (typeof maxWidth !== 'number' || !Number.isFinite(maxWidth) || maxWidth <= 0 || text.length === 0) {
    return '';
  }
  if (safeMeasureWithHost(measureWidth, host, ctx, text) <= maxWidth) {
    return text;
  }

  const releaseTail = '·本回释';
  let suffix = '…';
  let body = text;
  const countdownMatch = preserveCountdownTail ? /·余\d+回$/.exec(text) : null;
  if (preserveReleaseTail && text.endsWith(releaseTail)) {
    const releaseSuffix = `…${releaseTail}`;
    if (safeMeasureWithHost(measureWidth, host, ctx, releaseSuffix) <= maxWidth) {
      suffix = releaseSuffix;
      body = text.slice(0, text.length - releaseTail.length);
    }
  } else if (countdownMatch !== null) {
    const countdownTail = countdownMatch[0];
    const countdownSuffix = `…${countdownTail}`;
    if (safeMeasureWithHost(measureWidth, host, ctx, countdownSuffix) <= maxWidth) {
      suffix = countdownSuffix;
      body = text.slice(0, text.length - countdownTail.length);
    }
  }
  if (suffix.length > 0 && safeMeasureWithHost(measureWidth, host, ctx, suffix) > maxWidth) {
    suffix = '';
  }

  let lo = 0;
  let hi = body.length;
  let best = suffix.length > 0 && safeMeasureWithHost(measureWidth, host, ctx, suffix) <= maxWidth ? suffix : '';
  while (lo <= hi) {
    const rawMid = (lo + hi) >>> 1;
    const mid = clampSliceEnd(body, rawMid);
    const candidate = `${body.slice(0, mid)}${suffix}`;
    if (safeMeasureWithHost(measureWidth, host, ctx, candidate) <= maxWidth) {
      best = candidate;
      lo = rawMid + 1;
    } else {
      hi = rawMid - 1;
    }
  }
  return best;
}

function readSafeVisualString(visual: IntentVisual, key: keyof IntentVisual): string {
  try {
    const val = visual[key];
    if (typeof val !== 'string' || val.length === 0) {
      return '';
    }
    return val.length <= MAX_INTENT_PLATE_LEN
      ? val
      : val.slice(0, clampSliceEnd(val, MAX_INTENT_PLATE_LEN));
  } catch {
    return '';
  }
}

function safeMeasureWithHost<THost, TCtx>(
  measureWidth: (host: THost, ctx: TCtx, text: string) => number,
  host: THost,
  ctx: TCtx,
  text: string,
): number {
  try {
    const w = measureWidth(host, ctx, text);
    return typeof w === 'number' && Number.isFinite(w) ? w : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function resolveFittingPrimaryPlateTextCore<THost, TCtx>(
  host: THost,
  ctx: TCtx,
  measureWidth: (host: THost, ctx: TCtx, text: string) => number,
  visual: IntentVisual,
  maxWidth: number,
): string {
  if (
    visual == null ||
    typeof visual !== 'object' ||
    typeof measureWidth !== 'function' ||
    typeof maxWidth !== 'number' ||
    !Number.isFinite(maxWidth) ||
    maxWidth <= 0
  ) {
    return '';
  }
  const plateText = readSafeVisualString(visual, 'plateText');
  const compactPlateText = readSafeVisualString(visual, 'compactPlateText');
  const ultraCompactPlateText = readSafeVisualString(visual, 'ultraCompactPlateText');

  if (plateText.length > 0 && safeMeasureWithHost(measureWidth, host, ctx, plateText) <= maxWidth) {
    return plateText;
  }
  if (
    compactPlateText.length > 0 &&
    safeMeasureWithHost(measureWidth, host, ctx, compactPlateText) <= maxWidth
  ) {
    return compactPlateText;
  }
  if (
    ultraCompactPlateText.length > 0 &&
    safeMeasureWithHost(measureWidth, host, ctx, ultraCompactPlateText) <= maxWidth
  ) {
    return ultraCompactPlateText;
  }

  const trimmedMini = readSafeVisualString(visual, 'miniText').trim();
  const requiresReleaseTag = plateText.includes('本回合释放');
  const requiresCountdownTag = /(?:剩余\s*\d+\s*回合|余\d+回)/.test(plateText);
  const requiresBackScaleTag = /后排?60%/.test(plateText);
  const miniPreservesRelease =
    !requiresReleaseTag || trimmedMini.includes('释放') || trimmedMini.includes('本回');
  const miniPreservesCountdown =
    !requiresCountdownTag || /(?:剩余\s*\d+\s*回合|余\d+回)/.test(trimmedMini);
  const miniPreservesBackScale = !requiresBackScaleTag || /后排?60%/.test(trimmedMini);
  if (
    trimmedMini.length > 0 &&
    miniPreservesRelease &&
    miniPreservesCountdown &&
    miniPreservesBackScale
  ) {
    const miniW = safeMeasureWithHost(measureWidth, host, ctx, trimmedMini);
    if (miniW > 0 && miniW <= maxWidth) {
      return trimmedMini;
    }
  }

  const tactical = readSafeVisualString(visual, 'tacticalPlateText');
  if (tactical.length > 0 && safeMeasureWithHost(measureWidth, host, ctx, tactical) <= maxWidth) {
    return tactical;
  }

  const fallbackSource =
    tactical.length > 0
      ? tactical
      : ultraCompactPlateText.length > 0
        ? ultraCompactPlateText
        : compactPlateText.length > 0
          ? compactPlateText
          : plateText;
  if (fallbackSource.length === 0) {
    return '';
  }
  return truncateTextWithHost(
    host,
    ctx,
    measureWidth,
    fallbackSource,
    maxWidth,
    requiresReleaseTag,
    requiresCountdownTag,
  );
}

function invokeDirectMeasure(
  measureFn: (text: string) => number,
  _ctx: undefined,
  text: string,
): number {
  if (typeof measureFn !== 'function') {
    return Number.POSITIVE_INFINITY;
  }
  return measureFn(text);
}

export function resolveFittingPrimaryPlateText(
  measureWidth: (text: string) => number,
  visual: IntentVisual,
  maxWidth: number,
): string {
  return resolveFittingPrimaryPlateTextCore(
    measureWidth,
    undefined,
    invokeDirectMeasure,
    visual,
    maxWidth,
  );
}

export function resolveCachedPrimaryPlateText<THost>(
  visual: IntentVisual,
  ctx: CanvasRenderingContext2D,
  maxWidth: number,
  host: THost,
  measureWidth: (host: THost, ctx: CanvasRenderingContext2D, text: string) => number,
): string {
  if (visual == null || typeof visual !== 'object' || typeof measureWidth !== 'function') {
    return '';
  }
  if (ctx == null || typeof ctx !== 'object') {
    return resolveFittingPrimaryPlateTextCore(host, ctx, measureWidth, visual, maxWidth);
  }
  let font = '';
  try {
    const rawFont = ctx.font;
    font = typeof rawFont === 'string' ? rawFont : '';
  } catch {
    return resolveFittingPrimaryPlateTextCore(host, ctx, measureWidth, visual, maxWidth);
  }
  let perVisual = PRIMARY_PLATE_FIT_CACHE.get(ctx);
  const cached = perVisual?.get(visual);
  if (
    cached !== undefined &&
    Object.is(cached.maxWidth, maxWidth) &&
    cached.font === font &&
    cached.measureWidth === measureWidth &&
    cached.host === host
  ) {
    return cached.text;
  }
  const text = resolveFittingPrimaryPlateTextCore(host, ctx, measureWidth, visual, maxWidth);
  if (perVisual === undefined) {
    perVisual = new WeakMap<IntentVisual, PrimaryPlateFitCacheEntry>();
    PRIMARY_PLATE_FIT_CACHE.set(ctx, perVisual);
  }
  if (cached !== undefined) {
    cached.maxWidth = maxWidth;
    cached.font = font;
    cached.measureWidth = measureWidth;
    cached.host = host;
    cached.text = text;
  } else {
    perVisual.set(visual, { maxWidth, font, measureWidth, host, text });
  }
  return text;
}
