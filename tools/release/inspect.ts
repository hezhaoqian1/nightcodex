import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_RELEASE_BUDGETS,
  REPO_ROOT as BUILD_REPO_ROOT,
  assertOptionalAbortSignal,
  compareAscii,
  evaluateBuildBudgets,
  extractChunkNameFromPathWithSortedKnown,
  findForbiddenSymlinkAncestor,
  formatUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  readRegularFileSafeBounded,
  snapshotAndValidateReleaseBudgetConfig,
  validateCliArgv,
  validateWindowsPathSegments,
  verifyBuildOutput,
  type BuildBudgetEvaluation,
  type BuildManifest,
  type BuildVerificationResult,
  type ChunkSizeBudget,
  type ReleaseBudgetConfig,
} from './build';
import {
  DEFAULT_MAX_BUNDLE_FILE_BYTES,
  NORMALIZED_RECEIPT_FILENAME,
  SHA256SUMS_FILENAME,
  verifyReleaseBundleWithManifest,
  type ReleaseBundleVerifyReport,
} from './bundle';
import {
  MAX_ARCHIVE_FILE_BYTES,
  MAX_MANIFEST_FILE_BYTES,
  loadManifestFromReleaseInput,
  toDecimalKb,
  validateBuildManifest,
  type TotalBudgetHeadroom,
} from './diff';
import {
  verifyAndReadReleaseArchive,
  type ReleaseVerifyReport,
  type VerifiedArchiveManifestInfo,
} from './pack';
import {
  DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES,
  MAX_RECEIPT_FILE_BYTES,
  verifyReleaseReceiptWithManifest,
  type ReleaseReceiptVerifyReport,
} from './verify-receipt';

const THIS_FILE = fileURLToPath(import.meta.url);
export const REPO_ROOT = BUILD_REPO_ROOT;

const BUILD_MANIFEST_FILENAME = 'build-manifest.json';
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const MD_CONTROL_AND_BIDI_RE =
  /[\x00-\x1f\x7f\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

const VALUE_TAKING_INSPECT_FLAGS: ReadonlySet<string> = new Set([
  '--target',
  '--sha256-file',
  '--bundle-dir',
  '--screenshots-dir',
  '--expected-aggregate-sha256',
  '--expected-archive-sha256',
  '--max-budget-pct',
  '--sort',
  '--format',
]);

export type InspectArtifactKind =
  | 'dist-dir'
  | 'manifest-file'
  | 'tar-gz'
  | 'receipt-file'
  | 'bundle-dir';

export type InspectOutputFormat = 'human' | 'json' | 'markdown';
export type InspectSortBy = 'util' | 'size' | 'name';

export interface InspectCliOptions {
  readonly targetPath: string;
  readonly sha256FilePath: string | null;
  readonly bundleDir: string | null;
  readonly screenshotsDir: string | null;
  readonly expectedAggregateSha256: string | null;
  readonly expectedArchiveSha256: string | null;
  readonly maxBudgetPct: number | null;
  readonly requireFull: boolean;
  readonly requireSmoke: boolean;
  readonly requireScreenshots: boolean;
  readonly sort: InspectSortBy;
  readonly format: InspectOutputFormat;
  readonly json: boolean;
  readonly help: boolean;
}

export interface InspectReleaseOptions {
  readonly targetPath?: string;
  readonly repoRoot?: string;
  readonly sha256FilePath?: string | null;
  readonly bundleDir?: string | null;
  readonly screenshotsDir?: string | null;
  readonly expectedAggregateSha256?: string | null;
  readonly expectedArchiveSha256?: string | null;
  readonly maxBudgetPct?: number | null;
  readonly requireFull?: boolean;
  readonly requireSmoke?: boolean;
  readonly requireScreenshots?: boolean;
  readonly sort?: InspectSortBy;
  readonly budgets?: ReleaseBudgetConfig;
  readonly maxManifestBytes?: number;
  readonly maxArchiveBytes?: number;
  readonly maxReceiptBytes?: number;
  readonly signal?: AbortSignal;
}

export interface InspectChunkBudgetEntry {
  readonly chunkName: string;
  readonly knownBudget: boolean;
  readonly fileCount: number;
  readonly rawBytes: number;
  readonly rawDecimalKb: number;
  readonly gzipBytes: number;
  readonly gzipDecimalKb: number;
  readonly maxRawBytes: number;
  readonly maxRawDecimalKb: number;
  readonly maxGzipBytes: number;
  readonly maxGzipDecimalKb: number;
  readonly rawHeadroomBytes: number;
  readonly rawHeadroomDecimalKb: number;
  readonly gzipHeadroomBytes: number;
  readonly gzipHeadroomDecimalKb: number;
  readonly rawUtilizationPct: number | null;
  readonly gzipUtilizationPct: number | null;
  readonly peakUtilizationPct: number | null;
  readonly overBudget: boolean;
}

export interface InspectGateCheck {
  readonly id:
    | 'artifact-verify'
    | 'release-budgets'
    | 'max-budget-pct'
    | 'expected-aggregate-sha256'
    | 'expected-archive-sha256'
    | 'receipt-policies';
  readonly ok: boolean;
  readonly message: string;
}

export interface InspectProvenanceSummary {
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly aggregateSha256: string | null;
  readonly archiveSha256: string | null;
  readonly archiveBytes: number | null;
  readonly receiptMode: 'fast' | 'full' | null;
  readonly smokeIncluded: boolean | null;
  readonly screenshotCount: number | null;
  readonly sha256SumsVerified: boolean | null;
}

export interface InspectTotalsSummary {
  readonly fileCount: number;
  readonly rawBytes: number;
  readonly rawDecimalKb: number;
  readonly gzipBytes: number;
  readonly gzipDecimalKb: number;
  readonly jsRawBytes: number;
  readonly jsRawDecimalKb: number;
  readonly jsGzipBytes: number;
  readonly jsGzipDecimalKb: number;
  readonly cssRawBytes: number;
  readonly cssRawDecimalKb: number;
  readonly cssGzipBytes: number;
  readonly cssGzipDecimalKb: number;
  readonly htmlRawBytes: number;
  readonly htmlRawDecimalKb: number;
  readonly htmlGzipBytes: number;
  readonly htmlGzipDecimalKb: number;
  readonly budgets: {
    readonly jsRaw: TotalBudgetHeadroom;
    readonly jsGzip: TotalBudgetHeadroom;
    readonly cssRaw: TotalBudgetHeadroom;
    readonly cssGzip: TotalBudgetHeadroom;
  };
}

export interface ReleaseInspectReport {
  readonly ok: boolean;
  readonly artifactKind: InspectArtifactKind | null;
  readonly inputPath: string;
  readonly sort: InspectSortBy;
  readonly maxBudgetPct: number | null;
  readonly durationMs: number;
  readonly provenance: InspectProvenanceSummary;
  readonly totals: InspectTotalsSummary | null;
  readonly chunks: readonly InspectChunkBudgetEntry[];
  readonly budgets: BuildBudgetEvaluation | null;
  readonly gates: {
    readonly ok: boolean;
    readonly checks: readonly InspectGateCheck[];
    readonly failures: readonly string[];
  };
  readonly errors: readonly string[];
}

export interface FormatInspectMarkdownOptions {
  readonly includeInputPath?: boolean;
  readonly maxErrorItems?: number;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function roundMs(ms: number): number {
  return normalizeZero(Math.round(ms * 100) / 100);
}

function hasOwn(obj: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizePathForCompare(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  const rootPrefix = path.parse(resolved).root;
  let normalized = resolved;
  while (normalized.length > rootPrefix.length && normalized.endsWith(path.sep)) {
    normalized = normalized.slice(0, -1);
  }
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function pathsEqual(a: string, b: string): boolean {
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

function safeRealpath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  try {
    return typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(resolved)
      : fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function normalizeLeadingDotSlash(relPath: string): string {
  let out = relPath;
  while (out.startsWith('./')) {
    out = out.slice(2);
  }
  return out;
}

function assertSafeInspectPath(raw: string, displayLabel: string, flag: string): void {
  const segErr = validateWindowsPathSegments(raw, displayLabel, flag);
  if (segErr !== null) {
    throw new Error(segErr);
  }
}

function resolveSafeInspectRepoRoot(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawRepoRoot)
  ) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty path without NUL or ASCII control characters).`,
    );
  }
  assertSafeInspectPath(rawRepoRoot, rawRepoRoot, 'repoRoot');
  const resolved = path.resolve(rawRepoRoot);
  assertSafeInspectPath(resolved, rawRepoRoot, 'repoRoot');
  if (pathsEqual(path.parse(resolved).root, resolved)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

function assertCleanPathString(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0 || CONTROL_CHARS_RE.test(raw)) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(raw)}" (expected non-empty path without NUL or ASCII control characters).`,
    );
  }
  return raw;
}

function assertPositiveSafeInt(raw: unknown, label: string): number {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(raw)}" (expected positive safe integer).`);
  }
  return normalizeZero(raw);
}

function assertStrictBoolean(raw: unknown, label: string): boolean {
  if (typeof raw !== 'boolean') {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(raw)}" (expected boolean).`);
  }
  return raw;
}

function parseSha256HexOption(raw: unknown, flag: string): string {
  if (typeof raw !== 'string' || CONTROL_CHARS_RE.test(raw) || raw.trim() !== raw) {
    throw new Error(`Invalid ${flag} "${formatUntrustedValue(raw)}" (expected 64-char hex SHA-256).`);
  }
  const lowered = raw.toLowerCase();
  if (!SHA256_HEX_RE.test(lowered)) {
    throw new Error(`Invalid ${flag} "${raw}" (expected 64-char hex SHA-256).`);
  }
  return lowered;
}

function parseMaxBudgetPctOption(
  raw: unknown,
  flag = '--max-budget-pct',
  allowString = true,
): number {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (allowString && typeof raw === 'string') {
    if (CONTROL_CHARS_RE.test(raw) || raw.trim() !== raw || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) {
      throw new Error(`Invalid ${flag} "${raw}" (expected finite number in (0, 100]).`);
    }
    num = Number(raw);
  } else {
    throw new Error(
      `Invalid ${flag} "${formatUntrustedValue(raw)}" (expected finite number in (0, 100]).`,
    );
  }
  if (!Number.isFinite(num) || num <= 0 || num > 100) {
    throw new Error(`Invalid ${flag} "${formatUntrustedValue(raw)}" (expected finite number in (0, 100]).`);
  }
  return normalizeZero(num);
}

function parseSortOption(raw: unknown): InspectSortBy {
  if (raw === 'util' || raw === 'size' || raw === 'name') {
    return raw;
  }
  throw new Error(
    `Invalid --sort "${formatUntrustedValue(raw)}" (expected "util", "size", or "name").`,
  );
}

function computeUtilizationPct(actual: number, limit: number): number | null {
  if (limit <= 0) {
    return actual === 0 ? 0 : null;
  }
  const scaled = Math.round((actual / limit) * 10_000) / 100;
  if (!Number.isFinite(scaled)) {
    return null;
  }
  return normalizeZero(scaled);
}

function parseExactDecimalNumber(value: number): { readonly digits: bigint; readonly scale: number } {
  const s = String(value).toLowerCase();
  const [mantissaPart, expPart] = s.split('e');
  const exp = expPart !== undefined ? Number.parseInt(expPart, 10) : 0;
  const dotIdx = mantissaPart!.indexOf('.');
  const fracLen = dotIdx >= 0 ? mantissaPart!.length - dotIdx - 1 : 0;
  const digitsStr = (dotIdx >= 0 ? mantissaPart!.replace('.', '') : mantissaPart!).replace(/^0+/, '') || '0';
  const totalShift = exp - fracLen;
  if (totalShift >= 0) {
    return { digits: BigInt(digitsStr) * (10n ** BigInt(totalShift)), scale: 0 };
  }
  return { digits: BigInt(digitsStr), scale: -totalShift };
}

function exceedsBudgetPct(actual: number, limit: number, maxBudgetPct: number): boolean {
  if (actual < 0) {
    return false;
  }
  if (limit <= 0) {
    return actual > 0;
  }
  const a = parseExactDecimalNumber(actual);
  const l = parseExactDecimalNumber(limit);
  const p = parseExactDecimalNumber(maxBudgetPct);
  const lhs = a.digits * 100n * (10n ** BigInt(l.scale + p.scale));
  const rhs = l.digits * p.digits * (10n ** BigInt(a.scale));
  return lhs > rhs;
}

function exactUtilizationRatio(actual: number, limit: number): number {
  if (limit <= 0) {
    return actual > 0 ? Number.POSITIVE_INFINITY : 0;
  }
  return actual / limit;
}

function buildTotalBudgetHeadroom(actualBytes: number, limitBytes: number): TotalBudgetHeadroom {
  const headroomBytes = normalizeZero(limitBytes - actualBytes);
  return {
    limitBytes: normalizeZero(limitBytes),
    limitDecimalKb: toDecimalKb(limitBytes),
    headBytes: normalizeZero(actualBytes),
    headDecimalKb: toDecimalKb(actualBytes),
    headroomBytes,
    headroomDecimalKb: toDecimalKb(headroomBytes),
    utilizationPct: computeUtilizationPct(actualBytes, limitBytes),
    overBudget: actualBytes > limitBytes,
  };
}

export function parseInspectCliArgs(
  argv: readonly string[],
  repoRoot: string = REPO_ROOT,
): InspectCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const safeRepoRoot = resolveSafeInspectRepoRoot(repoRoot);

  let targetPath: string | null = null;
  let sawTargetFlag = false;
  let sawPositional = false;
  let sha256FilePath: string | null = null;
  let sawSha256File = false;
  let bundleDir: string | null = null;
  let sawBundleDir = false;
  let screenshotsDir: string | null = null;
  let sawScreenshotsDir = false;
  let expectedAggregateSha256: string | null = null;
  let sawExpectedAggregate = false;
  let expectedArchiveSha256: string | null = null;
  let sawExpectedArchive = false;
  let maxBudgetPct: number | null = null;
  let sawMaxBudgetPct = false;
  let requireFull = false;
  let sawRequireFull = false;
  let requireSmoke = false;
  let sawRequireSmoke = false;
  let requireScreenshots = false;
  let sawRequireScreenshots = false;
  let sort: InspectSortBy = 'util';
  let sawSort = false;
  let format: InspectOutputFormat = 'human';
  let sawFormat = false;
  let sawJson = false;
  let help = false;
  let sawHelp = false;

  const consumeFlagValue = (flag: string, idx: number, eqValue: string | null): { value: string; nextIndex: number } => {
    let raw: string | undefined;
    let nextIndex = idx;
    if (eqValue !== null) {
      raw = eqValue;
    } else {
      raw = validatedArgv[idx + 1];
      nextIndex = idx + 1;
    }
    if (
      raw === undefined ||
      raw.trim().length === 0 ||
      raw.trimStart().startsWith('-') ||
      CONTROL_CHARS_RE.test(raw)
    ) {
      throw new Error(`Option ${flag} requires a non-empty valid value.`);
    }
    return { value: raw, nextIndex };
  };

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (CONTROL_CHARS_RE.test(arg)) {
      throw new Error('CLI arguments must not contain NUL or ASCII control characters.');
    }
    if (arg === '-h' || arg === '--help') {
      if (sawHelp) {
        throw new Error('Duplicate --help option.');
      }
      help = true;
      sawHelp = true;
      continue;
    }
    if (arg === '--json') {
      if (sawJson) {
        throw new Error('Duplicate --json option.');
      }
      if (sawFormat) {
        throw new Error('Options --json and --format are mutually exclusive.');
      }
      sawJson = true;
      format = 'json';
      continue;
    }
    if (arg === '--require-full') {
      if (sawRequireFull) {
        throw new Error('Duplicate --require-full option.');
      }
      requireFull = true;
      sawRequireFull = true;
      continue;
    }
    if (arg === '--require-smoke') {
      if (sawRequireSmoke) {
        throw new Error('Duplicate --require-smoke option.');
      }
      requireSmoke = true;
      sawRequireSmoke = true;
      continue;
    }
    if (arg === '--require-screenshots') {
      if (sawRequireScreenshots) {
        throw new Error('Duplicate --require-screenshots option.');
      }
      requireScreenshots = true;
      sawRequireScreenshots = true;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const eqValue = eqIdx >= 0 ? arg.slice(eqIdx + 1) : null;

    if (flag === '--target') {
      if (sawTargetFlag || sawPositional) {
        throw new Error('Duplicate target path: specify either positional <target-path> or --target once.');
      }
      const { value, nextIndex } = consumeFlagValue('--target', i, eqValue);
      assertSafeInspectPath(value, value, '--target');
      const resolved = path.resolve(process.cwd(), value);
      assertSafeInspectPath(resolved, value, '--target');
      targetPath = resolved;
      sawTargetFlag = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--sha256-file') {
      if (sawSha256File) {
        throw new Error('Duplicate --sha256-file option.');
      }
      const { value, nextIndex } = consumeFlagValue('--sha256-file', i, eqValue);
      assertSafeInspectPath(value, value, '--sha256-file');
      const resolved = path.resolve(process.cwd(), value);
      assertSafeInspectPath(resolved, value, '--sha256-file');
      sha256FilePath = resolved;
      sawSha256File = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--bundle-dir') {
      if (sawBundleDir) {
        throw new Error('Duplicate --bundle-dir option.');
      }
      const { value, nextIndex } = consumeFlagValue('--bundle-dir', i, eqValue);
      assertSafeInspectPath(value, value, '--bundle-dir');
      const resolved = path.resolve(process.cwd(), value);
      assertSafeInspectPath(resolved, value, '--bundle-dir');
      bundleDir = resolved;
      sawBundleDir = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--screenshots-dir') {
      if (sawScreenshotsDir) {
        throw new Error('Duplicate --screenshots-dir option.');
      }
      const { value, nextIndex } = consumeFlagValue('--screenshots-dir', i, eqValue);
      assertSafeInspectPath(value, value, '--screenshots-dir');
      const resolved = path.resolve(process.cwd(), value);
      assertSafeInspectPath(resolved, value, '--screenshots-dir');
      screenshotsDir = resolved;
      sawScreenshotsDir = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--expected-aggregate-sha256') {
      if (sawExpectedAggregate) {
        throw new Error('Duplicate --expected-aggregate-sha256 option.');
      }
      const { value, nextIndex } = consumeFlagValue('--expected-aggregate-sha256', i, eqValue);
      expectedAggregateSha256 = parseSha256HexOption(value, '--expected-aggregate-sha256');
      sawExpectedAggregate = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--expected-archive-sha256') {
      if (sawExpectedArchive) {
        throw new Error('Duplicate --expected-archive-sha256 option.');
      }
      const { value, nextIndex } = consumeFlagValue('--expected-archive-sha256', i, eqValue);
      expectedArchiveSha256 = parseSha256HexOption(value, '--expected-archive-sha256');
      sawExpectedArchive = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--max-budget-pct') {
      if (sawMaxBudgetPct) {
        throw new Error('Duplicate --max-budget-pct option.');
      }
      const { value, nextIndex } = consumeFlagValue('--max-budget-pct', i, eqValue);
      maxBudgetPct = parseMaxBudgetPctOption(value, '--max-budget-pct');
      sawMaxBudgetPct = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--sort') {
      if (sawSort) {
        throw new Error('Duplicate --sort option.');
      }
      const { value, nextIndex } = consumeFlagValue('--sort', i, eqValue);
      sort = parseSortOption(value);
      sawSort = true;
      i = nextIndex;
      continue;
    }
    if (flag === '--format') {
      if (sawJson) {
        throw new Error('Options --json and --format are mutually exclusive.');
      }
      if (sawFormat) {
        throw new Error('Duplicate --format option.');
      }
      const { value, nextIndex } = consumeFlagValue('--format', i, eqValue);
      if (value !== 'human' && value !== 'json' && value !== 'markdown') {
        throw new Error(`Invalid --format "${value}" (expected "human", "json", or "markdown").`);
      }
      format = value;
      sawFormat = true;
      i = nextIndex;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    }
    if (sawPositional || sawTargetFlag) {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
    if (arg.trim().length === 0 || CONTROL_CHARS_RE.test(arg)) {
      throw new Error('Target path must be a non-empty valid path.');
    }
    assertSafeInspectPath(arg, arg, 'target path');
    const resolved = path.resolve(process.cwd(), arg);
    assertSafeInspectPath(resolved, arg, 'target path');
    targetPath = resolved;
    sawPositional = true;
  }

  return {
    targetPath: targetPath ?? path.join(safeRepoRoot, 'dist'),
    sha256FilePath,
    bundleDir,
    screenshotsDir,
    expectedAggregateSha256,
    expectedArchiveSha256,
    maxBudgetPct,
    requireFull,
    requireSmoke,
    requireScreenshots,
    sort,
    format,
    json: format === 'json',
    help,
  };
}

function summarizeManifestAndChunks(
  manifest: BuildManifest,
  budgets: ReleaseBudgetConfig,
  sort: InspectSortBy,
): {
  readonly totals: InspectTotalsSummary;
  readonly chunks: readonly InspectChunkBudgetEntry[];
  readonly budgetEval: BuildBudgetEvaluation;
} {
  const budgetEval = evaluateBuildBudgets(manifest, budgets);
  const sortedKnown = Array.from(
    new Set([...budgets.requiredChunks, ...Object.keys(budgets.chunkBudgets)]),
  )
    .filter((name) => name.length > 0)
    .sort((a, b) => b.length - a.length || compareAscii(a, b));

  let filesJsRaw = 0;
  let filesJsGzip = 0;
  let filesCssRaw = 0;
  let filesCssGzip = 0;
  const groups = new Map<
    string,
    {
      chunkName: string;
      knownBudget: boolean;
      fileCount: number;
      rawBytes: number;
      gzipBytes: number;
      ceiling: ChunkSizeBudget;
    }
  >();

  for (const file of manifest.files) {
    if (file.kind === 'js') {
      filesJsRaw += file.rawBytes;
      filesJsGzip += file.gzipBytes;
      const normPath = normalizeLeadingDotSlash(file.path);
      const extracted = extractChunkNameFromPathWithSortedKnown(normPath, sortedKnown);
      const groupKey = extracted !== null ? `chunk:${extracted}` : `file:${normPath}`;
      const chunkName = extracted !== null ? extracted : normPath;
      const known =
        extracted !== null && hasOwn(budgets.chunkBudgets, extracted)
          ? budgets.chunkBudgets[extracted]
          : undefined;
      const ceiling: ChunkSizeBudget =
        known ?? {
          maxRawBytes: budgets.maxUnknownJsChunkRawBytes,
          maxGzipBytes: budgets.maxUnknownJsChunkGzipBytes,
        };
      const existing = groups.get(groupKey);
      if (existing !== undefined) {
        existing.fileCount += 1;
        existing.rawBytes += file.rawBytes;
        existing.gzipBytes += file.gzipBytes;
      } else {
        groups.set(groupKey, {
          chunkName,
          knownBudget: known !== undefined,
          fileCount: 1,
          rawBytes: file.rawBytes,
          gzipBytes: file.gzipBytes,
          ceiling,
        });
      }
    } else if (file.kind === 'css') {
      filesCssRaw += file.rawBytes;
      filesCssGzip += file.gzipBytes;
    }
  }

  const effJsRaw = Math.max(manifest.totals.jsRawBytes, filesJsRaw);
  const effJsGzip = Math.max(manifest.totals.jsGzipBytes, filesJsGzip);
  const effCssRaw = Math.max(manifest.totals.cssRawBytes, filesCssRaw);
  const effCssGzip = Math.max(manifest.totals.cssGzipBytes, filesCssGzip);

  const totals: InspectTotalsSummary = {
    fileCount: normalizeZero(manifest.totals.fileCount),
    rawBytes: normalizeZero(manifest.totals.rawBytes),
    rawDecimalKb: toDecimalKb(manifest.totals.rawBytes),
    gzipBytes: normalizeZero(manifest.totals.gzipBytes),
    gzipDecimalKb: toDecimalKb(manifest.totals.gzipBytes),
    jsRawBytes: normalizeZero(effJsRaw),
    jsRawDecimalKb: toDecimalKb(effJsRaw),
    jsGzipBytes: normalizeZero(effJsGzip),
    jsGzipDecimalKb: toDecimalKb(effJsGzip),
    cssRawBytes: normalizeZero(effCssRaw),
    cssRawDecimalKb: toDecimalKb(effCssRaw),
    cssGzipBytes: normalizeZero(effCssGzip),
    cssGzipDecimalKb: toDecimalKb(effCssGzip),
    htmlRawBytes: normalizeZero(manifest.totals.htmlRawBytes),
    htmlRawDecimalKb: toDecimalKb(manifest.totals.htmlRawBytes),
    htmlGzipBytes: normalizeZero(manifest.totals.htmlGzipBytes),
    htmlGzipDecimalKb: toDecimalKb(manifest.totals.htmlGzipBytes),
    budgets: {
      jsRaw: buildTotalBudgetHeadroom(effJsRaw, budgets.maxTotalJsRawBytes),
      jsGzip: buildTotalBudgetHeadroom(effJsGzip, budgets.maxTotalJsGzipBytes),
      cssRaw: buildTotalBudgetHeadroom(effCssRaw, budgets.maxTotalCssRawBytes),
      cssGzip: buildTotalBudgetHeadroom(effCssGzip, budgets.maxTotalCssGzipBytes),
    },
  };

  interface SortableChunk {
    readonly entry: InspectChunkBudgetEntry;
    readonly peakExactRatio: number;
  }
  const sortable: SortableChunk[] = [];
  for (const g of groups.values()) {
    const rawUtil = computeUtilizationPct(g.rawBytes, g.ceiling.maxRawBytes);
    const gzipUtil = computeUtilizationPct(g.gzipBytes, g.ceiling.maxGzipBytes);
    const peakExactRatio = Math.max(
      exactUtilizationRatio(g.rawBytes, g.ceiling.maxRawBytes),
      exactUtilizationRatio(g.gzipBytes, g.ceiling.maxGzipBytes),
    );
    const peakUtilizationPct =
      rawUtil === null || gzipUtil === null ? null : Math.max(rawUtil, gzipUtil);
    const rawHeadroomBytes = normalizeZero(g.ceiling.maxRawBytes - g.rawBytes);
    const gzipHeadroomBytes = normalizeZero(g.ceiling.maxGzipBytes - g.gzipBytes);
    sortable.push({
      peakExactRatio,
      entry: {
        chunkName: g.chunkName,
        knownBudget: g.knownBudget,
        fileCount: g.fileCount,
        rawBytes: normalizeZero(g.rawBytes),
        rawDecimalKb: toDecimalKb(g.rawBytes),
        gzipBytes: normalizeZero(g.gzipBytes),
        gzipDecimalKb: toDecimalKb(g.gzipBytes),
        maxRawBytes: normalizeZero(g.ceiling.maxRawBytes),
        maxRawDecimalKb: toDecimalKb(g.ceiling.maxRawBytes),
        maxGzipBytes: normalizeZero(g.ceiling.maxGzipBytes),
        maxGzipDecimalKb: toDecimalKb(g.ceiling.maxGzipBytes),
        rawHeadroomBytes,
        rawHeadroomDecimalKb: toDecimalKb(rawHeadroomBytes),
        gzipHeadroomBytes,
        gzipHeadroomDecimalKb: toDecimalKb(gzipHeadroomBytes),
        rawUtilizationPct: rawUtil,
        gzipUtilizationPct: gzipUtil,
        peakUtilizationPct,
        overBudget: g.rawBytes > g.ceiling.maxRawBytes || g.gzipBytes > g.ceiling.maxGzipBytes,
      },
    });
  }

  sortable.sort((a, b) => {
    if (sort === 'name') {
      return compareAscii(a.entry.chunkName, b.entry.chunkName);
    }
    if (sort === 'size') {
      if (b.entry.rawBytes !== a.entry.rawBytes) {
        return b.entry.rawBytes - a.entry.rawBytes;
      }
      return compareAscii(a.entry.chunkName, b.entry.chunkName);
    }
    if (b.peakExactRatio !== a.peakExactRatio) {
      return b.peakExactRatio - a.peakExactRatio;
    }
    if (b.entry.rawBytes !== a.entry.rawBytes) {
      return b.entry.rawBytes - a.entry.rawBytes;
    }
    return compareAscii(a.entry.chunkName, b.entry.chunkName);
  });

  return {
    totals,
    chunks: sortable.map((s) => s.entry),
    budgetEval,
  };
}

export function inspectReleaseArtifact(options: InspectReleaseOptions = {}): ReleaseInspectReport {
  const start = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid inspect options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }

  let rawTargetPath: unknown;
  let rawRepoRoot: unknown;
  let rawSha256FilePath: unknown;
  let rawBundleDir: unknown;
  let rawScreenshotsDir: unknown;
  let rawExpectedAggregate: unknown;
  let rawExpectedArchive: unknown;
  let rawMaxBudgetPct: unknown;
  let rawRequireFull: unknown;
  let rawRequireSmoke: unknown;
  let rawRequireScreenshots: unknown;
  let rawSort: unknown;
  let rawBudgets: unknown;
  let rawMaxManifestBytes: unknown;
  let rawMaxArchiveBytes: unknown;
  let rawMaxReceiptBytes: unknown;
  let rawSignal: unknown;
  try {
    rawTargetPath = options.targetPath;
    rawRepoRoot = options.repoRoot;
    rawSha256FilePath = options.sha256FilePath;
    rawBundleDir = options.bundleDir;
    rawScreenshotsDir = options.screenshotsDir;
    rawExpectedAggregate = options.expectedAggregateSha256;
    rawExpectedArchive = options.expectedArchiveSha256;
    rawMaxBudgetPct = options.maxBudgetPct;
    rawRequireFull = options.requireFull;
    rawRequireSmoke = options.requireSmoke;
    rawRequireScreenshots = options.requireScreenshots;
    rawSort = options.sort;
    rawBudgets = options.budgets;
    rawMaxManifestBytes = options.maxManifestBytes;
    rawMaxArchiveBytes = options.maxArchiveBytes;
    rawMaxReceiptBytes = options.maxReceiptBytes;
    rawSignal = options.signal;
  } catch (err: unknown) {
    throw new Error(`Invalid inspect options: failed reading option property (${formatUnknownError(err)}).`);
  }

  const signal = assertOptionalAbortSignal(rawSignal);
  const checkAborted = (): void => {
    if (signal?.aborted) {
      throw new Error('Release inspect aborted by signal.');
    }
  };
  checkAborted();

  const resolvedRepoRoot =
    rawRepoRoot !== undefined ? resolveSafeInspectRepoRoot(rawRepoRoot) : REPO_ROOT;
  const requireFull =
    rawRequireFull !== undefined ? assertStrictBoolean(rawRequireFull, 'requireFull') : false;
  const requireSmoke =
    rawRequireSmoke !== undefined ? assertStrictBoolean(rawRequireSmoke, 'requireSmoke') : false;
  const requireScreenshots =
    rawRequireScreenshots !== undefined
      ? assertStrictBoolean(rawRequireScreenshots, 'requireScreenshots')
      : false;
  const sort = rawSort !== undefined ? parseSortOption(rawSort) : 'util';
  const maxBudgetPct =
    rawMaxBudgetPct !== undefined && rawMaxBudgetPct !== null
      ? parseMaxBudgetPctOption(rawMaxBudgetPct, 'maxBudgetPct', false)
      : null;
  const expectedAggregateSha256 =
    rawExpectedAggregate !== undefined && rawExpectedAggregate !== null
      ? parseSha256HexOption(rawExpectedAggregate, 'expectedAggregateSha256')
      : null;
  const expectedArchiveSha256 =
    rawExpectedArchive !== undefined && rawExpectedArchive !== null
      ? parseSha256HexOption(rawExpectedArchive, 'expectedArchiveSha256')
      : null;
  const budgets =
    rawBudgets !== undefined
      ? snapshotAndValidateReleaseBudgetConfig(rawBudgets)
      : DEFAULT_RELEASE_BUDGETS;
  const maxManifestBytes =
    rawMaxManifestBytes !== undefined
      ? assertPositiveSafeInt(rawMaxManifestBytes, 'maxManifestBytes')
      : MAX_MANIFEST_FILE_BYTES;
  const maxArchiveBytes =
    rawMaxArchiveBytes !== undefined
      ? assertPositiveSafeInt(rawMaxArchiveBytes, 'maxArchiveBytes')
      : Math.max(MAX_ARCHIVE_FILE_BYTES, DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES);
  const maxReceiptBytes =
    rawMaxReceiptBytes !== undefined
      ? assertPositiveSafeInt(rawMaxReceiptBytes, 'maxReceiptBytes')
      : MAX_RECEIPT_FILE_BYTES;

  const targetRaw =
    rawTargetPath !== undefined
      ? assertCleanPathString(rawTargetPath, 'targetPath')
      : path.join(resolvedRepoRoot, 'dist');
  assertSafeInspectPath(targetRaw, targetRaw, 'targetPath');
  const resolvedTarget = path.resolve(resolvedRepoRoot, targetRaw);
  assertSafeInspectPath(resolvedTarget, targetRaw, 'targetPath');

  const resolveOptionalPath = (rawVal: unknown, label: string): string | null => {
    if (rawVal === undefined || rawVal === null) {
      return null;
    }
    const clean = assertCleanPathString(rawVal, label);
    assertSafeInspectPath(clean, clean, label);
    const resolved = path.resolve(resolvedRepoRoot, clean);
    assertSafeInspectPath(resolved, clean, label);
    return resolved;
  };

  const resolvedSha256File = resolveOptionalPath(rawSha256FilePath, 'sha256FilePath');
  const resolvedBundleDir = resolveOptionalPath(rawBundleDir, 'bundleDir');
  const resolvedScreenshotsDir = resolveOptionalPath(rawScreenshotsDir, 'screenshotsDir');

  const errors: string[] = [];
  const gatesChecks: InspectGateCheck[] = [];
  const gatesFailures: string[] = [];

  const failReport = (
    artifactKind: InspectArtifactKind | null,
    provenance: InspectProvenanceSummary,
    totals: InspectTotalsSummary | null,
    chunks: readonly InspectChunkBudgetEntry[],
    budgetEval: BuildBudgetEvaluation | null,
  ): ReleaseInspectReport => {
    return {
      ok: false,
      artifactKind,
      inputPath: resolvedTarget,
      sort,
      maxBudgetPct,
      durationMs: roundMs(performance.now() - start),
      provenance,
      totals,
      chunks,
      budgets: budgetEval,
      gates: {
        ok: gatesFailures.length === 0 && errors.length === 0,
        checks: gatesChecks,
        failures: gatesFailures,
      },
      errors,
    };
  };

  const emptyProvenance: InspectProvenanceSummary = {
    packageName: null,
    packageVersion: null,
    aggregateSha256: null,
    archiveSha256: null,
    archiveBytes: null,
    receiptMode: null,
    smokeIncluded: null,
    screenshotCount: null,
    sha256SumsVerified: null,
  };

  // Upfront top-down symlink ancestor check BEFORE lstatSync (target + all optional paths)
  const checkPathNotSymlinked = (
    p: string,
    label: string,
    requireExists: boolean,
  ): string | null => {
    const anc = findForbiddenSymlinkAncestor(p);
    if (anc.kind === 'symlink') {
      return `${label} "${p}" traverses forbidden symbolic link/junction ancestor "${anc.ancestor}".`;
    }
    if (anc.kind === 'error') {
      return `Failed to inspect ancestor "${anc.ancestor}" of ${label} "${p}": ${anc.message}`;
    }
    if (!requireExists) {
      try {
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink()) {
          return `${label} "${p}" must not be a symbolic link or junction.`;
        }
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          return `Cannot inspect ${label} "${p}": ${formatUnknownError(err)}`;
        }
      }
    }
    return null;
  };

  const repoRootAncErr = checkPathNotSymlinked(resolvedRepoRoot, 'Option repoRoot', false);
  if (repoRootAncErr !== null) {
    errors.push(repoRootAncErr);
    gatesChecks.push({ id: 'artifact-verify', ok: false, message: repoRootAncErr });
    gatesFailures.push(repoRootAncErr);
    return failReport(null, emptyProvenance, null, [], null);
  }
  const targetAncErr = checkPathNotSymlinked(resolvedTarget, 'Inspect target', true);
  if (targetAncErr !== null) {
    errors.push(targetAncErr);
    gatesChecks.push({ id: 'artifact-verify', ok: false, message: targetAncErr });
    gatesFailures.push(targetAncErr);
    return failReport(null, emptyProvenance, null, [], null);
  }
  for (const [optPath, optLabel] of [
    [resolvedSha256File, 'Option --sha256-file'],
    [resolvedBundleDir, 'Option --bundle-dir'],
    [resolvedScreenshotsDir, 'Option --screenshots-dir'],
  ] as const) {
    if (optPath !== null) {
      const optErr = checkPathNotSymlinked(optPath, optLabel, false);
      if (optErr !== null) {
        errors.push(optErr);
        gatesChecks.push({ id: 'artifact-verify', ok: false, message: optErr });
        gatesFailures.push(optErr);
        return failReport(null, emptyProvenance, null, [], null);
      }
    }
  }

  checkAborted();
  let targetStat: fs.BigIntStats;
  try {
    targetStat = fs.lstatSync(resolvedTarget, { bigint: true });
  } catch (err: unknown) {
    const msg = `Cannot inspect target "${resolvedTarget}": ${formatUnknownError(err)}`;
    errors.push(msg);
    gatesChecks.push({ id: 'artifact-verify', ok: false, message: msg });
    gatesFailures.push(msg);
    return failReport(null, emptyProvenance, null, [], null);
  }

  if (targetStat.isSymbolicLink()) {
    const msg = `Inspect target "${resolvedTarget}" must not be a symbolic link or junction.`;
    errors.push(msg);
    gatesChecks.push({ id: 'artifact-verify', ok: false, message: msg });
    gatesFailures.push(msg);
    return failReport(null, emptyProvenance, null, [], null);
  }

  // Classify artifact unambiguously
  let artifactKind: InspectArtifactKind | null = null;
  let dirHasSha256Sums = false;
  let preParsedManifestJson: unknown = undefined;

  if (targetStat.isDirectory()) {
    let entries: string[];
    try {
      entries = fs.readdirSync(resolvedTarget);
    } catch (err: unknown) {
      const msg = `Failed to list directory "${resolvedTarget}": ${formatUnknownError(err)}`;
      errors.push(msg);
      gatesChecks.push({ id: 'artifact-verify', ok: false, message: msg });
      gatesFailures.push(msg);
      return failReport(null, emptyProvenance, null, [], null);
    }
    const entrySet = new Set(entries);
    const hasExactManifest = entrySet.has(BUILD_MANIFEST_FILENAME);
    const hasExactReceipt = entrySet.has(NORMALIZED_RECEIPT_FILENAME);
    dirHasSha256Sums = entrySet.has(SHA256SUMS_FILENAME);
    const miscasedManifest = entries.some(
      (e) => e !== BUILD_MANIFEST_FILENAME && e.toLowerCase() === BUILD_MANIFEST_FILENAME.toLowerCase(),
    );
    const miscasedReceipt = entries.some(
      (e) => e !== NORMALIZED_RECEIPT_FILENAME && e.toLowerCase() === NORMALIZED_RECEIPT_FILENAME.toLowerCase(),
    );
    const miscasedSha256Sums = entries.some(
      (e) => e !== SHA256SUMS_FILENAME && e.toLowerCase() === SHA256SUMS_FILENAME.toLowerCase(),
    );

    if (miscasedManifest) {
      errors.push(
        `Directory "${resolvedTarget}" has mis-cased "${BUILD_MANIFEST_FILENAME}" entry; exact lowercase casing is required.`,
      );
    }
    if (miscasedReceipt) {
      errors.push(
        `Directory "${resolvedTarget}" has mis-cased "${NORMALIZED_RECEIPT_FILENAME}" entry; exact lowercase casing is required.`,
      );
    }
    if (hasExactReceipt && miscasedSha256Sums) {
      errors.push(
        `Bundle directory "${resolvedTarget}" has mis-cased "${SHA256SUMS_FILENAME}" entry; exact uppercase casing is required.`,
      );
    }
    if (hasExactManifest && hasExactReceipt) {
      errors.push(
        `Directory "${resolvedTarget}" is ambiguous: contains both "${BUILD_MANIFEST_FILENAME}" and "${NORMALIZED_RECEIPT_FILENAME}".`,
      );
    } else if (hasExactManifest) {
      artifactKind = 'dist-dir';
    } else if (hasExactReceipt) {
      artifactKind = 'bundle-dir';
    } else if (errors.length === 0) {
      errors.push(
        `Directory "${resolvedTarget}" is neither a dist directory (missing "${BUILD_MANIFEST_FILENAME}") nor a handoff bundle directory (missing "${NORMALIZED_RECEIPT_FILENAME}").`,
      );
    }
  } else if (targetStat.isFile()) {
    if (resolvedTarget.toLowerCase().endsWith('.tar.gz')) {
      artifactKind = 'tar-gz';
    } else {
      const readLimit = Math.max(maxManifestBytes, maxReceiptBytes);
      const fileRead = readRegularFileSafeBounded({
        filePath: resolvedTarget,
        maxBytes: readLimit,
        minBytes: 1,
        label: `inspect target "${resolvedTarget}"`,
        expectedStat: targetStat,
      });
      if (!fileRead.ok) {
        errors.push(fileRead.error);
      } else {
        let text: string;
        try {
          text = STRICT_UTF8_DECODER.decode(fileRead.buffer);
        } catch (err: unknown) {
          errors.push(`Target file "${resolvedTarget}" is not valid UTF-8: ${formatUnknownError(err)}`);
          text = '';
        }
        if (errors.length === 0 && text.startsWith('\uFEFF')) {
          errors.push(`Target file "${resolvedTarget}" contains forbidden UTF-8 BOM.`);
        }
        if (errors.length === 0) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch (err: unknown) {
            errors.push(`Target file "${resolvedTarget}" is not valid JSON: ${formatUnknownError(err)}`);
            parsed = null;
          }
          if (errors.length === 0) {
            if (!isPlainObject(parsed)) {
              errors.push(`Target JSON file "${resolvedTarget}" must be a plain JSON object.`);
            } else {
              const isReceipt =
                hasOwn(parsed, 'steps') || hasOwn(parsed, 'preflight') || hasOwn(parsed, 'pack');
              const isManifest = hasOwn(parsed, 'files') && hasOwn(parsed, 'totals');
              if (isReceipt && isManifest) {
                errors.push(
                  `Target JSON file "${resolvedTarget}" is ambiguous (matches both build-manifest and receipt schemas).`,
                );
              } else if (isReceipt) {
                if (fileRead.buffer.byteLength > maxReceiptBytes) {
                  errors.push(
                    `Receipt file "${resolvedTarget}" (${fileRead.buffer.byteLength} B) exceeds maxReceiptBytes (${maxReceiptBytes} B).`,
                  );
                } else {
                  artifactKind = 'receipt-file';
                }
              } else if (isManifest) {
                if (fileRead.buffer.byteLength > maxManifestBytes) {
                  errors.push(
                    `Manifest file "${resolvedTarget}" (${fileRead.buffer.byteLength} B) exceeds maxManifestBytes (${maxManifestBytes} B).`,
                  );
                } else {
                  artifactKind = 'manifest-file';
                  preParsedManifestJson = parsed;
                }
              } else {
                errors.push(
                  `Target JSON file "${resolvedTarget}" is neither a recognized build-manifest.json nor a ReleaseCutReport receipt.json.`,
                );
              }
            }
          }
        }
      }
    }
  } else {
    errors.push(`Inspect target "${resolvedTarget}" must be a regular file or directory.`);
  }

  if (artifactKind === null || errors.length > 0) {
    const msg = errors[0] ?? 'Failed to classify inspect target.';
    gatesChecks.push({ id: 'artifact-verify', ok: false, message: msg });
    gatesFailures.push(msg);
    return failReport(artifactKind, emptyProvenance, null, [], null);
  }

  // Flag compatibility fail-closed checks (routed to accurate gate IDs)
  const compatChecks: Array<{ readonly id: InspectGateCheck['id']; readonly message: string }> = [];
  if (resolvedSha256File !== null && artifactKind !== 'tar-gz') {
    compatChecks.push({
      id: 'artifact-verify',
      message: `Option --sha256-file is only valid for tar-gz artifacts (got "${artifactKind}").`,
    });
  }
  if ((resolvedBundleDir !== null || resolvedScreenshotsDir !== null) && artifactKind !== 'receipt-file') {
    compatChecks.push({
      id: 'artifact-verify',
      message: `Options --bundle-dir and --screenshots-dir are only valid for receipt-file artifacts (got "${artifactKind}").`,
    });
  }
  if (
    expectedArchiveSha256 !== null &&
    artifactKind !== 'tar-gz' &&
    artifactKind !== 'receipt-file' &&
    artifactKind !== 'bundle-dir'
  ) {
    compatChecks.push({
      id: 'expected-archive-sha256',
      message: `Option --expected-archive-sha256 is not supported for "${artifactKind}" artifacts (requires tar-gz, receipt-file, or bundle-dir).`,
    });
  }
  if (
    (requireFull || requireSmoke || requireScreenshots) &&
    artifactKind !== 'receipt-file' &&
    artifactKind !== 'bundle-dir'
  ) {
    compatChecks.push({
      id: 'receipt-policies',
      message: `Policy flags (--require-full/--require-smoke/--require-screenshots) require receipt-file or bundle-dir provenance (got "${artifactKind}").`,
    });
  }
  if (compatChecks.length > 0) {
    for (const cc of compatChecks) {
      errors.push(cc.message);
      gatesFailures.push(cc.message);
      gatesChecks.push({ id: cc.id, ok: false, message: cc.message });
    }
    return failReport(artifactKind, emptyProvenance, null, [], null);
  }

  // Single-pass verification & manifest extraction by artifact kind
  checkAborted();
  let verifiedOk = false;
  let manifest: BuildManifest | null = null;
  let provenance: InspectProvenanceSummary = emptyProvenance;

  const acceptVerifiedManifest = (vm: VerifiedArchiveManifestInfo | null): void => {
    if (vm === null) {
      return;
    }
    if (vm.manifestRawBytes <= 0 || vm.manifestRawBytes > maxManifestBytes) {
      errors.push(
        `Archived "${BUILD_MANIFEST_FILENAME}" (${vm.manifestRawBytes} B) exceeds maxManifestBytes (${maxManifestBytes} B).`,
      );
      verifiedOk = false;
      manifest = null;
      return;
    }
    manifest = vm.manifest;
  };

  if (artifactKind === 'dist-dir') {
    const buildVer: BuildVerificationResult = verifyBuildOutput(resolvedTarget);
    if (!buildVer.ok) {
      for (const e of buildVer.errors) {
        errors.push(e);
      }
    }
    try {
      const loaded = loadManifestFromReleaseInput(resolvedTarget, {
        maxManifestBytes,
        maxArchiveBytes,
        maxReceiptBytes,
      });
      if (loaded.inputKind !== 'dist-dir') {
        errors.push(
          `Directory "${resolvedTarget}" changed classification concurrently during inspection (expected "dist-dir", got "${loaded.inputKind}").`,
        );
        verifiedOk = false;
      } else {
        manifest = loaded.manifest;
        const manifestScripts = loaded.manifest.entry.scripts.map(normalizeLeadingDotSlash);
        const verifiedScripts = buildVer.scripts.map(normalizeLeadingDotSlash);
        const manifestStyles = loaded.manifest.entry.stylesheets.map(normalizeLeadingDotSlash);
        const verifiedStyles = buildVer.stylesheets.map(normalizeLeadingDotSlash);
        const arrayEq = (a: readonly string[], b: readonly string[]): boolean =>
          a.length === b.length && a.every((v, idx) => v === b[idx]);
        let entryParityOk = true;
        if (buildVer.ok && !arrayEq(manifestScripts, verifiedScripts)) {
          errors.push(
            `Manifest entry.scripts mismatch against verified index.html scripts (${manifestScripts.join(', ')} vs ${verifiedScripts.join(', ')}).`,
          );
          entryParityOk = false;
        }
        if (buildVer.ok && !arrayEq(manifestStyles, verifiedStyles)) {
          errors.push(
            `Manifest entry.stylesheets mismatch against verified index.html stylesheets (${manifestStyles.join(', ')} vs ${verifiedStyles.join(', ')}).`,
          );
          entryParityOk = false;
        }
        provenance = {
          ...emptyProvenance,
          packageName: loaded.manifest.packageName,
          packageVersion: loaded.manifest.packageVersion,
          aggregateSha256: loaded.manifest.aggregateSha256,
        };
        verifiedOk = buildVer.ok && entryParityOk;
      }
    } catch (err: unknown) {
      errors.push(formatUnknownError(err));
      verifiedOk = false;
    }
  } else if (artifactKind === 'manifest-file') {
    try {
      const validated = validateBuildManifest(preParsedManifestJson, resolvedTarget);
      manifest = validated;
      provenance = {
        ...emptyProvenance,
        packageName: validated.packageName,
        packageVersion: validated.packageVersion,
        aggregateSha256: validated.aggregateSha256,
      };
      verifiedOk = true;
    } catch (err: unknown) {
      errors.push(formatUnknownError(err));
      verifiedOk = false;
    }
  } else if (artifactKind === 'tar-gz') {
    const res = verifyAndReadReleaseArchive({
      archivePath: resolvedTarget,
      sha256FilePath: resolvedSha256File,
      maxUncompressedBytes: maxArchiveBytes,
    });
    const rep: ReleaseVerifyReport = res.report;
    const vm: VerifiedArchiveManifestInfo | null = res.verifiedManifest;
    verifiedOk = rep.ok;
    if (!rep.ok) {
      for (const e of rep.errors) {
        errors.push(e);
      }
    }
    acceptVerifiedManifest(vm);
    provenance = {
      ...emptyProvenance,
      packageName: rep.packageName,
      packageVersion: rep.packageVersion,
      aggregateSha256: rep.aggregateSha256,
      archiveSha256: rep.archiveSha256.length > 0 ? rep.archiveSha256 : null,
      archiveBytes: rep.archiveBytes > 0 ? rep.archiveBytes : null,
    };
  } else if (artifactKind === 'receipt-file') {
    const res = verifyReleaseReceiptWithManifest({
      receiptPath: resolvedTarget,
      bundleDir: resolvedBundleDir,
      screenshotsDir: resolvedScreenshotsDir,
      requireFull,
      requireSmoke,
      requireScreenshots,
      maxReceiptBytes,
      maxArchiveUncompressedBytes: maxArchiveBytes,
    });
    const rep: ReleaseReceiptVerifyReport = res.report;
    verifiedOk = rep.ok;
    if (!rep.ok) {
      for (const e of rep.errors) {
        errors.push(e);
      }
    }
    acceptVerifiedManifest(res.verifiedArchiveManifest);
    provenance = {
      packageName: rep.packageName,
      packageVersion: rep.packageVersion,
      aggregateSha256: rep.aggregateSha256,
      archiveSha256: rep.archiveSha256,
      archiveBytes: rep.archiveVerify?.archiveBytes ?? null,
      receiptMode: rep.receiptMode,
      smokeIncluded: rep.receiptMode === null ? null : rep.smokeIncluded,
      screenshotCount:
        rep.receiptMode === null
          ? null
          : rep.screenshots.checked
            ? rep.screenshots.files.filter((f) => f.ok).length
            : 0,
      sha256SumsVerified: null,
    };
  } else {
    // bundle-dir
    let receiptRepForContainment: ReleaseReceiptVerifyReport | null = null;
    if (dirHasSha256Sums) {
      const res = verifyReleaseBundleWithManifest({
        bundleDir: resolvedTarget,
        requireFull,
        requireSmoke,
        requireScreenshots,
        maxFileBytes: Math.max(DEFAULT_MAX_BUNDLE_FILE_BYTES, maxArchiveBytes, maxReceiptBytes),
        maxReceiptBytes,
        maxArchiveUncompressedBytes: maxArchiveBytes,
      });
      const rep: ReleaseBundleVerifyReport = res.report;
      receiptRepForContainment = rep.receiptVerification;
      verifiedOk = rep.ok;
      if (!rep.ok) {
        for (const e of rep.errors) {
          errors.push(e);
        }
      }
      acceptVerifiedManifest(res.verifiedArchiveManifest);
      provenance = {
        packageName: rep.packageName,
        packageVersion: rep.packageVersion,
        aggregateSha256: rep.aggregateSha256,
        archiveSha256: rep.archiveSha256,
        archiveBytes: rep.receiptVerification?.archiveVerify?.archiveBytes ?? null,
        receiptMode: rep.receiptMode,
        smokeIncluded:
          rep.receiptMode === null ? null : (rep.receiptVerification?.smokeIncluded ?? null),
        screenshotCount: rep.receiptMode === null ? null : rep.screenshotCount,
        sha256SumsVerified: rep.manifestVerification?.ok ?? false,
      };
    } else {
      const receiptPath = path.join(resolvedTarget, NORMALIZED_RECEIPT_FILENAME);
      const res = verifyReleaseReceiptWithManifest({
        receiptPath,
        bundleDir: resolvedTarget,
        requireFull,
        requireSmoke,
        requireScreenshots,
        maxReceiptBytes,
        maxArchiveUncompressedBytes: maxArchiveBytes,
      });
      const rep: ReleaseReceiptVerifyReport = res.report;
      receiptRepForContainment = rep;
      verifiedOk = rep.ok;
      if (!rep.ok) {
        for (const e of rep.errors) {
          errors.push(e);
        }
      }
      acceptVerifiedManifest(res.verifiedArchiveManifest);
      provenance = {
        packageName: rep.packageName,
        packageVersion: rep.packageVersion,
        aggregateSha256: rep.aggregateSha256,
        archiveSha256: rep.archiveSha256,
        archiveBytes: rep.archiveVerify?.archiveBytes ?? null,
        receiptMode: rep.receiptMode,
        smokeIncluded: rep.receiptMode === null ? null : rep.smokeIncluded,
        screenshotCount:
          rep.receiptMode === null
            ? null
            : rep.screenshots.checked
              ? rep.screenshots.files.filter((f) => f.ok).length
              : 0,
        sha256SumsVerified: null,
      };
    }

    // Post-verification bundle-dir TOCTOU & exact-case direct-child containment check
    if (verifiedOk) {
      try {
        const liveEntries = fs.readdirSync(resolvedTarget);
        const liveSet = new Set(liveEntries);
        const liveHasManifest = liveEntries.some(
          (e) => e.toLowerCase() === BUILD_MANIFEST_FILENAME.toLowerCase(),
        );
        const liveHasExactReceipt = liveSet.has(NORMALIZED_RECEIPT_FILENAME);
        const liveHasExactSums = liveSet.has(SHA256SUMS_FILENAME);
        const liveHasMiscasedSums = liveEntries.some(
          (e) => e !== SHA256SUMS_FILENAME && e.toLowerCase() === SHA256SUMS_FILENAME.toLowerCase(),
        );
        if (liveHasManifest) {
          errors.push(
            `Bundle directory "${resolvedTarget}" concurrently gained "${BUILD_MANIFEST_FILENAME}" during verification.`,
          );
          verifiedOk = false;
        }
        if (!liveHasExactReceipt || liveHasMiscasedSums || liveHasExactSums !== dirHasSha256Sums) {
          errors.push(
            `Bundle directory "${resolvedTarget}" root entries changed concurrently during verification.`,
          );
          verifiedOk = false;
        }
        const canonicalBundleRoot = safeRealpath(resolvedTarget);
        if (receiptRepForContainment !== null) {
          const checkChild = (childPath: string | null, label: string, requiredExactName?: string): void => {
            if (childPath === null) {
              return;
            }
            const resolvedChild = safeRealpath(childPath);
            const childBase = path.basename(resolvedChild);
            if (!pathsEqual(path.dirname(resolvedChild), canonicalBundleRoot)) {
              errors.push(`Bundle ${label} "${childPath}" escapes bundle directory "${resolvedTarget}".`);
              verifiedOk = false;
            } else if (
              !liveSet.has(childBase) ||
              (requiredExactName !== undefined && childBase !== requiredExactName)
            ) {
              errors.push(`Bundle ${label} "${childBase}" missing or mis-cased in "${resolvedTarget}".`);
              verifiedOk = false;
            }
          };
          checkChild(receiptRepForContainment.archivePath, 'archive');
          checkChild(receiptRepForContainment.sha256FilePath, 'checksum sidecar');
          if (receiptRepForContainment.screenshots.checked && receiptRepForContainment.screenshots.resolvedDir !== null) {
            checkChild(receiptRepForContainment.screenshots.resolvedDir, 'screens directory', 'screens');
          }
        }
      } catch (err: unknown) {
        errors.push(
          `Failed post-verification bundle directory re-check on "${resolvedTarget}": ${formatUnknownError(err)}`,
        );
        verifiedOk = false;
      }
    }
  }

  gatesChecks.push({
    id: 'artifact-verify',
    ok: verifiedOk,
    message: verifiedOk
      ? `${artifactKind} cryptographic & structural verification PASSED.`
      : `${artifactKind} verification FAILED (${errors.length} error(s)).`,
  });
  if (!verifiedOk) {
    gatesFailures.push(`${artifactKind} verification failed.`);
  }

  checkAborted();
  let totals: InspectTotalsSummary | null = null;
  let chunks: readonly InspectChunkBudgetEntry[] = [];
  let budgetEval: BuildBudgetEvaluation | null = null;

  if (manifest !== null) {
    const summarized = summarizeManifestAndChunks(manifest, budgets, sort);
    totals = summarized.totals;
    chunks = summarized.chunks;
    budgetEval = summarized.budgetEval;

    gatesChecks.push({
      id: 'release-budgets',
      ok: budgetEval.ok,
      message: budgetEval.ok
        ? `All ${budgetEval.evaluatedChunkCount} JS chunks + JS/CSS totals within release ceilings.`
        : `Release budget ceilings exceeded (${budgetEval.violations.length} violation(s)).`,
    });
    if (!budgetEval.ok) {
      for (const v of budgetEval.violations) {
        gatesFailures.push(v.message);
        errors.push(v.message);
      }
    }
  } else {
    const msg = 'Build manifest unavailable; cannot evaluate release size budgets.';
    gatesChecks.push({ id: 'release-budgets', ok: false, message: msg });
    gatesFailures.push(msg);
  }

  // Optional --max-budget-pct early-warning gate
  if (maxBudgetPct !== null) {
    if (totals === null) {
      const msg = `Gate --max-budget-pct (${maxBudgetPct}%) failed: manifest unavailable.`;
      gatesChecks.push({ id: 'max-budget-pct', ok: false, message: msg });
      gatesFailures.push(msg);
      errors.push(msg);
    } else {
      const pctViolations: string[] = [];
      const totalChecks: ReadonlyArray<{ readonly label: string; readonly metric: TotalBudgetHeadroom }> = [
        { label: 'total JS raw', metric: totals.budgets.jsRaw },
        { label: 'total JS gzip9', metric: totals.budgets.jsGzip },
        { label: 'total CSS raw', metric: totals.budgets.cssRaw },
        { label: 'total CSS gzip9', metric: totals.budgets.cssGzip },
      ];
      for (const tc of totalChecks) {
        if (exceedsBudgetPct(tc.metric.headBytes, tc.metric.limitBytes, maxBudgetPct)) {
          const pctStr = tc.metric.utilizationPct !== null ? `${tc.metric.utilizationPct.toFixed(2)}%` : '∞';
          pctViolations.push(
            `${tc.label} is at ${pctStr} (${tc.metric.headDecimalKb.toFixed(2)}/${tc.metric.limitDecimalKb.toFixed(2)} kB), exceeding --max-budget-pct=${maxBudgetPct}%.`,
          );
        }
      }
      for (const ch of chunks) {
        if (exceedsBudgetPct(ch.rawBytes, ch.maxRawBytes, maxBudgetPct)) {
          const pctStr = ch.rawUtilizationPct !== null ? `${ch.rawUtilizationPct.toFixed(2)}%` : '∞';
          pctViolations.push(
            `chunk "${ch.chunkName}" raw is at ${pctStr} (${ch.rawDecimalKb.toFixed(2)}/${ch.maxRawDecimalKb.toFixed(2)} kB), exceeding --max-budget-pct=${maxBudgetPct}%.`,
          );
        }
        if (exceedsBudgetPct(ch.gzipBytes, ch.maxGzipBytes, maxBudgetPct)) {
          const pctStr = ch.gzipUtilizationPct !== null ? `${ch.gzipUtilizationPct.toFixed(2)}%` : '∞';
          pctViolations.push(
            `chunk "${ch.chunkName}" gzip9 is at ${pctStr} (${ch.gzipDecimalKb.toFixed(2)}/${ch.maxGzipDecimalKb.toFixed(2)} kB), exceeding --max-budget-pct=${maxBudgetPct}%.`,
          );
        }
      }
      const pctOk = pctViolations.length === 0;
      gatesChecks.push({
        id: 'max-budget-pct',
        ok: pctOk,
        message: pctOk
          ? `All total & per-chunk metrics are within ${maxBudgetPct}% budget utilization threshold.`
          : `${pctViolations.length} metric(s) exceeded --max-budget-pct=${maxBudgetPct}%.`,
      });
      if (!pctOk) {
        for (const pv of pctViolations) {
          gatesFailures.push(pv);
          errors.push(pv);
        }
      }
    }
  }

  // Optional SHA-256 pinning gates (fail closed when artifact verification did not succeed!)
  if (expectedAggregateSha256 !== null) {
    if (!verifiedOk || manifest === null) {
      const msg = `Cannot confirm expected aggregateSha256 pin (${expectedAggregateSha256.slice(0, 12)}) because artifact verification failed.`;
      gatesChecks.push({ id: 'expected-aggregate-sha256', ok: false, message: msg });
      gatesFailures.push(msg);
      errors.push(msg);
    } else {
      const actual = provenance.aggregateSha256;
      const match =
        actual !== null &&
        actual === expectedAggregateSha256 &&
        manifest.aggregateSha256 === expectedAggregateSha256;
      const msg = match
        ? `Build aggregateSha256 matches expected pin (${expectedAggregateSha256.slice(0, 12)}).`
        : `Build aggregateSha256 mismatch: expected ${expectedAggregateSha256}, got ${actual ?? '(unavailable)'}.`;
      gatesChecks.push({ id: 'expected-aggregate-sha256', ok: match, message: msg });
      if (!match) {
        gatesFailures.push(msg);
        errors.push(msg);
      }
    }
  }

  if (expectedArchiveSha256 !== null) {
    if (!verifiedOk) {
      const msg = `Cannot confirm expected archiveSha256 pin (${expectedArchiveSha256.slice(0, 12)}) because artifact verification failed.`;
      gatesChecks.push({ id: 'expected-archive-sha256', ok: false, message: msg });
      gatesFailures.push(msg);
      errors.push(msg);
    } else {
      const actual = provenance.archiveSha256;
      const match = actual !== null && actual === expectedArchiveSha256;
      const msg = match
        ? `Archive archiveSha256 matches expected pin (${expectedArchiveSha256.slice(0, 12)}).`
        : `Archive archiveSha256 mismatch: expected ${expectedArchiveSha256}, got ${actual ?? '(unavailable)'}.`;
      gatesChecks.push({ id: 'expected-archive-sha256', ok: match, message: msg });
      if (!match) {
        gatesFailures.push(msg);
        errors.push(msg);
      }
    }
  }

  const allGatesOk = gatesFailures.length === 0 && gatesChecks.every((c) => c.ok);
  const overallOk = verifiedOk && allGatesOk && errors.length === 0;

  return {
    ok: overallOk,
    artifactKind,
    inputPath: resolvedTarget,
    sort,
    maxBudgetPct,
    durationMs: roundMs(performance.now() - start),
    provenance,
    totals,
    chunks,
    budgets: budgetEval,
    gates: {
      ok: allGatesOk,
      checks: gatesChecks,
      failures: gatesFailures,
    },
    errors,
  };
}

export function formatInspectUsage(): string {
  return [
    'Usage: node --import ./tools/balance/ts-loader.mjs tools/release/inspect.ts [<target-path>] [options]',
    '',
    'Read-only release artifact inspector, budget headroom gate & post-deploy verifier.',
    'Auto-detects: dist-dir | manifest-file | tar-gz | receipt-file | bundle-dir (default: ./dist).',
    '',
    'Options:',
    '  --target <path>                      Explicit target path (mutually exclusive with positional)',
    '  --sha256-file <path>                 Sidecar .sha256 override (tar-gz only)',
    '  --bundle-dir <dir>                   Relocated bundle dir (receipt-file only)',
    '  --screenshots-dir <dir>              Relocated screenshots dir (receipt-file only)',
    '  --expected-aggregate-sha256 <64hex>  Pin expected build aggregateSha256 (all 5 kinds)',
    '  --expected-archive-sha256 <64hex>    Pin expected archiveSha256 (tar-gz/receipt/bundle)',
    '  --max-budget-pct <0..100>            Fail if any total or chunk exceeds <pct>% of ceiling',
    '  --require-full                       Fail unless receipt mode is "full" (receipt/bundle only)',
    '  --require-smoke                      Fail unless smoke passed (receipt/bundle only)',
    '  --require-screenshots                Fail unless 3 canonical PNGs verified (receipt/bundle only)',
    '  --sort <util|size|name>              JS chunk sort order (default: util)',
    '  --format <human|json|markdown>       Output format (default: human; mutually exclusive with --json)',
    '  --json                               Emit machine-readable ReleaseInspectReport JSON to stdout',
    '  -h, --help                           Show this help message',
  ].join('\n');
}

function formatFiniteFixed2(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  const fixed = normalizeZero(value).toFixed(2);
  return fixed === '-0.00' ? '0.00' : fixed;
}

function formatUtilPct(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  const fixed = normalizeZero(value).toFixed(2);
  return `${fixed === '-0.00' ? '0.00' : fixed}%`;
}

function stripMdControls(raw: unknown): string {
  const str = typeof raw === 'string' ? raw : formatUntrustedValue(raw);
  return str.replace(MD_CONTROL_AND_BIDI_RE, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeMdPlainText(raw: unknown): string {
  return stripMdControls(raw)
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function sanitizeMdCodeSpan(raw: unknown): string {
  const cleaned = stripMdControls(raw)
    .replace(/`/g, "'")
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return cleaned.length === 0 ? 'n/a' : `\`${cleaned}\``;
}

function sanitizeMdTableCodeCell(raw: unknown): string {
  const cleaned = stripMdControls(raw)
    .replace(/`/g, "'")
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\\+\|?|\|/g, (seq) => {
      if (seq.endsWith('|')) {
        const slashes = seq.slice(0, -1);
        return `${slashes}${slashes}\\|`;
      }
      return seq;
    });
  return cleaned.length === 0 ? 'n/a' : `\`${cleaned}\``;
}

interface InspectReportSnapshot {
  readonly ok: boolean;
  readonly artifactKind: string;
  readonly inputPath: string;
  readonly sort: string;
  readonly maxBudgetPct: number | null;
  readonly durationMsStr: string;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly aggregateSha256: string | null;
  readonly archiveSha256: string | null;
  readonly receiptMode: string | null;
  readonly smokeIncluded: boolean | null;
  readonly screenshotCount: number | null;
  readonly sha256SumsVerified: boolean | null;
  readonly totals: {
    readonly fileCount: string;
    readonly rawKb: string;
    readonly gzipKb: string;
    readonly jsRaw: { readonly head: string; readonly limit: string; readonly headroom: string; readonly util: string; readonly over: boolean };
    readonly jsGzip: { readonly head: string; readonly limit: string; readonly headroom: string; readonly util: string; readonly over: boolean };
    readonly cssRaw: { readonly head: string; readonly limit: string; readonly headroom: string; readonly util: string; readonly over: boolean };
    readonly cssGzip: { readonly head: string; readonly limit: string; readonly headroom: string; readonly util: string; readonly over: boolean };
  } | null;
  readonly chunks: readonly {
    readonly chunkName: string;
    readonly rawKb: string;
    readonly maxRawKb: string;
    readonly gzipKb: string;
    readonly maxGzipKb: string;
    readonly peakUtil: string;
    readonly overBudget: boolean;
  }[];
  readonly gatesOk: boolean;
  readonly gateChecks: readonly { readonly id: string; readonly ok: boolean; readonly message: string }[];
  readonly errors: readonly string[];
}

function snapshotInspectReport(report: ReleaseInspectReport): InspectReportSnapshot {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release inspect report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const safeReadProp = (obj: Readonly<Record<string, unknown>>, key: string, label: string): unknown => {
    try {
      return obj[key];
    } catch (err: unknown) {
      throw new Error(`Invalid release inspect report.${label}: failed reading property (${formatUnknownError(err)}).`);
    }
  };
  const safeReadIdx = (arr: readonly unknown[], idx: number, label: string): unknown => {
    try {
      return arr[idx];
    } catch (err: unknown) {
      throw new Error(`Invalid release inspect report.${label}[${idx}]: failed reading element (${formatUnknownError(err)}).`);
    }
  };
  const safeReadArrayEntries = (arr: readonly unknown[], label: string): readonly unknown[] => {
    let rawLen: unknown;
    try {
      rawLen = arr.length;
    } catch (err: unknown) {
      throw new Error(
        `Invalid release inspect report.${label}: failed reading length (${formatUnknownError(err)}).`,
      );
    }
    if (typeof rawLen !== 'number' || !Number.isSafeInteger(rawLen) || rawLen < 0) {
      throw new Error(
        `Invalid release inspect report.${label}.length "${formatUntrustedValue(rawLen)}" (expected non-negative safe integer).`,
      );
    }
    const entries: unknown[] = [];
    for (let i = 0; i < rawLen; i += 1) {
      let hasIdx: boolean;
      try {
        hasIdx = i in arr;
      } catch (err: unknown) {
        throw new Error(
          `Invalid release inspect report.${label}[${i}]: failed checking index (${formatUnknownError(err)}).`,
        );
      }
      if (!hasIdx) {
        throw new Error(`Invalid release inspect report.${label}[${i}] (sparse array hole).`);
      }
      entries.push(safeReadIdx(arr, i, label));
    }
    return entries;
  };

  const rawOk = safeReadProp(rawReport, 'ok', 'ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release inspect report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const rawProv = safeReadProp(rawReport, 'provenance', 'provenance');
  if (!isPlainObject(rawProv)) {
    throw new Error(
      `Invalid release inspect report.provenance "${formatUntrustedValue(rawProv)}" (expected plain object).`,
    );
  }
  const rawGates = safeReadProp(rawReport, 'gates', 'gates');
  if (!isPlainObject(rawGates)) {
    throw new Error(
      `Invalid release inspect report.gates "${formatUntrustedValue(rawGates)}" (expected plain object).`,
    );
  }
  const rawGatesOk = safeReadProp(rawGates, 'ok', 'gates.ok');
  if (typeof rawGatesOk !== 'boolean') {
    throw new Error(
      `Invalid release inspect report.gates.ok "${formatUntrustedValue(rawGatesOk)}" (expected boolean).`,
    );
  }
  const rawChecks = safeReadProp(rawGates, 'checks', 'gates.checks');
  if (!isSafeArray(rawChecks)) {
    throw new Error(
      `Invalid release inspect report.gates.checks "${formatUntrustedValue(rawChecks)}" (expected array).`,
    );
  }
  const checkItems = safeReadArrayEntries(rawChecks, 'gates.checks');
  const gateChecks: Array<{ readonly id: string; readonly ok: boolean; readonly message: string }> = [];
  for (let i = 0; i < checkItems.length; i += 1) {
    const item: unknown = checkItems[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid release inspect report.gates.checks[${i}] "${formatUntrustedValue(item)}" (expected plain object).`,
      );
    }
    const checkOk = safeReadProp(item, 'ok', `gates.checks[${i}].ok`);
    if (typeof checkOk !== 'boolean') {
      throw new Error(
        `Invalid release inspect report.gates.checks[${i}].ok "${formatUntrustedValue(checkOk)}" (expected boolean).`,
      );
    }
    gateChecks.push({
      id: formatUntrustedValue(safeReadProp(item, 'id', `gates.checks[${i}].id`)),
      ok: checkOk,
      message: formatUntrustedValue(safeReadProp(item, 'message', `gates.checks[${i}].message`)),
    });
  }

  const rawChunks = safeReadProp(rawReport, 'chunks', 'chunks');
  if (!isSafeArray(rawChunks)) {
    throw new Error(
      `Invalid release inspect report.chunks "${formatUntrustedValue(rawChunks)}" (expected array).`,
    );
  }
  const chunkItems = safeReadArrayEntries(rawChunks, 'chunks');
  const chunks: Array<{
    readonly chunkName: string;
    readonly rawKb: string;
    readonly maxRawKb: string;
    readonly gzipKb: string;
    readonly maxGzipKb: string;
    readonly peakUtil: string;
    readonly overBudget: boolean;
  }> = [];
  for (let i = 0; i < chunkItems.length; i += 1) {
    const item: unknown = chunkItems[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid release inspect report.chunks[${i}] "${formatUntrustedValue(item)}" (expected plain object).`,
      );
    }
    const over = safeReadProp(item, 'overBudget', `chunks[${i}].overBudget`);
    if (typeof over !== 'boolean') {
      throw new Error(
        `Invalid release inspect report.chunks[${i}].overBudget "${formatUntrustedValue(over)}" (expected boolean).`,
      );
    }
    chunks.push({
      chunkName: formatUntrustedValue(safeReadProp(item, 'chunkName', `chunks[${i}].chunkName`)),
      rawKb: formatFiniteFixed2(safeReadProp(item, 'rawDecimalKb', `chunks[${i}].rawDecimalKb`)),
      maxRawKb: formatFiniteFixed2(safeReadProp(item, 'maxRawDecimalKb', `chunks[${i}].maxRawDecimalKb`)),
      gzipKb: formatFiniteFixed2(safeReadProp(item, 'gzipDecimalKb', `chunks[${i}].gzipDecimalKb`)),
      maxGzipKb: formatFiniteFixed2(safeReadProp(item, 'maxGzipDecimalKb', `chunks[${i}].maxGzipDecimalKb`)),
      peakUtil: formatUtilPct(safeReadProp(item, 'peakUtilizationPct', `chunks[${i}].peakUtilizationPct`)),
      overBudget: over,
    });
  }

  const rawErrors = safeReadProp(rawReport, 'errors', 'errors');
  if (!isSafeArray(rawErrors)) {
    throw new Error(
      `Invalid release inspect report.errors "${formatUntrustedValue(rawErrors)}" (expected array).`,
    );
  }
  const errorItems = safeReadArrayEntries(rawErrors, 'errors');
  const errors: string[] = [];
  for (let i = 0; i < errorItems.length; i += 1) {
    errors.push(formatUntrustedValue(errorItems[i]));
  }

  let totalsSnap: InspectReportSnapshot['totals'] = null;
  const rawTotals = safeReadProp(rawReport, 'totals', 'totals');
  if (rawTotals !== null && rawTotals !== undefined) {
    if (!isPlainObject(rawTotals)) {
      throw new Error(
        `Invalid release inspect report.totals "${formatUntrustedValue(rawTotals)}" (expected plain object or null).`,
      );
    }
    const rawBudgetsObj = safeReadProp(rawTotals, 'budgets', 'totals.budgets');
    if (!isPlainObject(rawBudgetsObj)) {
      throw new Error(
        `Invalid release inspect report.totals.budgets "${formatUntrustedValue(rawBudgetsObj)}" (expected plain object).`,
      );
    }
    const snapTotalMetric = (key: string): {
      readonly head: string;
      readonly limit: string;
      readonly headroom: string;
      readonly util: string;
      readonly over: boolean;
    } => {
      const m = safeReadProp(rawBudgetsObj, key, `totals.budgets.${key}`);
      if (!isPlainObject(m)) {
        throw new Error(
          `Invalid release inspect report.totals.budgets.${key} "${formatUntrustedValue(m)}" (expected plain object).`,
        );
      }
      const over = safeReadProp(m, 'overBudget', `totals.budgets.${key}.overBudget`);
      if (typeof over !== 'boolean') {
        throw new Error(
          `Invalid release inspect report.totals.budgets.${key}.overBudget "${formatUntrustedValue(over)}" (expected boolean).`,
        );
      }
      return {
        head: formatFiniteFixed2(safeReadProp(m, 'headDecimalKb', `totals.budgets.${key}.headDecimalKb`)),
        limit: formatFiniteFixed2(safeReadProp(m, 'limitDecimalKb', `totals.budgets.${key}.limitDecimalKb`)),
        headroom: formatFiniteFixed2(safeReadProp(m, 'headroomDecimalKb', `totals.budgets.${key}.headroomDecimalKb`)),
        util: formatUtilPct(safeReadProp(m, 'utilizationPct', `totals.budgets.${key}.utilizationPct`)),
        over,
      };
    };
    const rawFileCount = safeReadProp(rawTotals, 'fileCount', 'totals.fileCount');
    totalsSnap = {
      fileCount:
        typeof rawFileCount === 'number' && Number.isSafeInteger(rawFileCount) && rawFileCount >= 0
          ? String(normalizeZero(rawFileCount))
          : 'n/a',
      rawKb: formatFiniteFixed2(safeReadProp(rawTotals, 'rawDecimalKb', 'totals.rawDecimalKb')),
      gzipKb: formatFiniteFixed2(safeReadProp(rawTotals, 'gzipDecimalKb', 'totals.gzipDecimalKb')),
      jsRaw: snapTotalMetric('jsRaw'),
      jsGzip: snapTotalMetric('jsGzip'),
      cssRaw: snapTotalMetric('cssRaw'),
      cssGzip: snapTotalMetric('cssGzip'),
    };
  }

  const rawArtifactKind = safeReadProp(rawReport, 'artifactKind', 'artifactKind');
  const rawInputPath = safeReadProp(rawReport, 'inputPath', 'inputPath');
  const rawSort = safeReadProp(rawReport, 'sort', 'sort');
  const rawMaxPct = safeReadProp(rawReport, 'maxBudgetPct', 'maxBudgetPct');
  if (rawMaxPct !== null && (typeof rawMaxPct !== 'number' || !Number.isFinite(rawMaxPct))) {
    throw new Error(
      `Invalid release inspect report.maxBudgetPct "${formatUntrustedValue(rawMaxPct)}" (expected finite number or null).`,
    );
  }
  const rawDurationMs = safeReadProp(rawReport, 'durationMs', 'durationMs');
  const rawPkgName = safeReadProp(rawProv, 'packageName', 'provenance.packageName');
  const rawPkgVer = safeReadProp(rawProv, 'packageVersion', 'provenance.packageVersion');
  const rawAggSha = safeReadProp(rawProv, 'aggregateSha256', 'provenance.aggregateSha256');
  const rawArchSha = safeReadProp(rawProv, 'archiveSha256', 'provenance.archiveSha256');
  const rawRecMode = safeReadProp(rawProv, 'receiptMode', 'provenance.receiptMode');
  const rawSmokeInc = safeReadProp(rawProv, 'smokeIncluded', 'provenance.smokeIncluded');
  if (rawSmokeInc !== null && typeof rawSmokeInc !== 'boolean') {
    throw new Error(
      `Invalid release inspect report.provenance.smokeIncluded "${formatUntrustedValue(rawSmokeInc)}" (expected boolean or null).`,
    );
  }
  const rawShotCnt = safeReadProp(rawProv, 'screenshotCount', 'provenance.screenshotCount');
  if (rawShotCnt !== null && (typeof rawShotCnt !== 'number' || !Number.isFinite(rawShotCnt))) {
    throw new Error(
      `Invalid release inspect report.provenance.screenshotCount "${formatUntrustedValue(rawShotCnt)}" (expected finite number or null).`,
    );
  }
  const rawSumsVer = safeReadProp(rawProv, 'sha256SumsVerified', 'provenance.sha256SumsVerified');
  if (rawSumsVer !== null && typeof rawSumsVer !== 'boolean') {
    throw new Error(
      `Invalid release inspect report.provenance.sha256SumsVerified "${formatUntrustedValue(rawSumsVer)}" (expected boolean or null).`,
    );
  }

  return {
    ok: rawOk,
    artifactKind:
      rawArtifactKind !== null && rawArtifactKind !== undefined
        ? formatUntrustedValue(rawArtifactKind)
        : 'unknown',
    inputPath: formatUntrustedValue(rawInputPath),
    sort: formatUntrustedValue(rawSort),
    maxBudgetPct: rawMaxPct !== null ? normalizeZero(rawMaxPct) : null,
    durationMsStr: formatFiniteFixed2(rawDurationMs),
    packageName: typeof rawPkgName === 'string' ? rawPkgName : null,
    packageVersion: typeof rawPkgVer === 'string' ? rawPkgVer : null,
    aggregateSha256: typeof rawAggSha === 'string' ? rawAggSha : null,
    archiveSha256: typeof rawArchSha === 'string' ? rawArchSha : null,
    receiptMode: typeof rawRecMode === 'string' ? rawRecMode : null,
    smokeIncluded: rawSmokeInc,
    screenshotCount: rawShotCnt !== null ? normalizeZero(rawShotCnt) : null,
    sha256SumsVerified: rawSumsVer,
    totals: totalsSnap,
    chunks,
    gatesOk: rawGatesOk,
    gateChecks,
    errors,
  };
}

export function formatInspectHumanReport(report: ReleaseInspectReport): string {
  const snap = snapshotInspectReport(report);
  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Inspect — ${snap.ok ? 'PASS' : 'FAIL'} (${snap.artifactKind}, ${snap.durationMsStr} ms)`,
  );
  lines.push(`Target     : ${snap.inputPath}`);
  if (snap.packageName !== null && snap.packageVersion !== null) {
    const modeStr = snap.receiptMode !== null ? `, mode=${snap.receiptMode}` : '';
    const smokeStr =
      snap.smokeIncluded !== null ? `, smoke=${snap.smokeIncluded ? 'PASS' : 'NONE'}` : '';
    lines.push(`Package    : ${snap.packageName}@${snap.packageVersion}${modeStr}${smokeStr}`);
  }
  if (snap.aggregateSha256 !== null) {
    lines.push(`BuildSHA   : ${snap.aggregateSha256}`);
  }
  if (snap.archiveSha256 !== null) {
    lines.push(`ArchiveSHA : ${snap.archiveSha256}`);
  }
  if (snap.sha256SumsVerified !== null) {
    lines.push(`SHA256SUMS : ${snap.sha256SumsVerified ? 'PASS' : 'FAIL'}`);
  }
  if (snap.screenshotCount !== null && snap.screenshotCount > 0) {
    lines.push(`Screens    : ${snap.screenshotCount}/3`);
  }
  if (snap.maxBudgetPct !== null) {
    lines.push(`MaxBudget% : ${snap.maxBudgetPct}%`);
  }

  if (snap.totals !== null) {
    lines.push('');
    lines.push(
      `Budget Headroom & Totals (${snap.totals.fileCount} files, ${snap.totals.rawKb} kB raw / ${snap.totals.gzipKb} kB gzip9):`,
    );
    const pushTotal = (
      label: string,
      m: { readonly head: string; readonly limit: string; readonly headroom: string; readonly util: string; readonly over: boolean },
    ): void => {
      lines.push(
        `  ${label.padEnd(10)}: ${m.head.padStart(7)} / ${m.limit.padStart(7)} kB  headroom=${m.headroom.padStart(7)} kB  (${m.util.padStart(7)})${m.over ? ' OVER' : ''}`,
      );
    };
    pushTotal('JS Raw', snap.totals.jsRaw);
    pushTotal('JS Gzip9', snap.totals.jsGzip);
    pushTotal('CSS Raw', snap.totals.cssRaw);
    pushTotal('CSS Gzip9', snap.totals.cssGzip);
  }

  if (snap.chunks.length > 0) {
    lines.push('');
    let width = 5;
    for (const c of snap.chunks) {
      if (c.chunkName.length > width) {
        width = c.chunkName.length;
      }
    }
    lines.push(`JS Chunks (sorted by ${snap.sort}):`);
    for (const c of snap.chunks) {
      lines.push(
        `  ${c.chunkName.padEnd(width)}  raw=${c.rawKb.padStart(6)}/${c.maxRawKb.padStart(6)} kB  gz9=${c.gzipKb.padStart(6)}/${c.maxGzipKb.padStart(6)} kB  peak=${c.peakUtil.padStart(7)}  ${c.overBudget ? 'OVER' : 'OK'}`,
      );
    }
  }

  if (snap.gateChecks.length > 0) {
    lines.push('');
    lines.push(`Gates (${snap.gatesOk ? 'PASS' : 'FAIL'}):`);
    for (const g of snap.gateChecks) {
      lines.push(`  [${g.ok ? 'PASS' : 'FAIL'}] ${g.id}: ${g.message}`);
    }
  }

  if (snap.errors.length > 0) {
    lines.push('');
    lines.push(`Errors (${snap.errors.length}):`);
    for (const e of snap.errors) {
      lines.push(`  - ${e}`);
    }
  }

  return lines.join('\n');
}

export function formatInspectMarkdownReport(
  report: ReleaseInspectReport,
  options?: FormatInspectMarkdownOptions,
): string {
  const snap = snapshotInspectReport(report);
  let includeInputPath = false;
  let maxErrorItems = 20;
  if (options !== undefined) {
    const rawOpts: unknown = options;
    if (!isPlainObject(rawOpts)) {
      throw new Error(
        `Invalid formatInspectMarkdownReport options "${formatUntrustedValue(rawOpts)}" (expected plain object).`,
      );
    }
    let rawInc: unknown;
    let rawMax: unknown;
    try {
      rawInc = rawOpts['includeInputPath'];
      rawMax = rawOpts['maxErrorItems'];
    } catch (err: unknown) {
      throw new Error(
        `Invalid formatInspectMarkdownReport options: failed reading property (${formatUnknownError(err)}).`,
      );
    }
    if (rawInc !== undefined) {
      includeInputPath = assertStrictBoolean(rawInc, 'includeInputPath');
    }
    if (rawMax !== undefined) {
      if (typeof rawMax !== 'number' || !Number.isSafeInteger(rawMax) || rawMax < 1 || rawMax > 1000) {
        throw new Error(
          `Invalid maxErrorItems "${formatUntrustedValue(rawMax)}" (expected integer in [1, 1000]).`,
        );
      }
      maxErrorItems = rawMax;
    }
  }

  const lines: string[] = [];
  const overall = snap.ok ? 'PASS' : 'FAIL';
  lines.push(`# Nightcodex Release Inspect — ${overall}`);
  lines.push('');
  lines.push(`- **Status**: \`${overall}\` (${snap.durationMsStr} ms)`);
  lines.push(`- **Artifact Kind**: ${sanitizeMdCodeSpan(snap.artifactKind)}`);
  if (includeInputPath) {
    lines.push(`- **Target**: ${sanitizeMdCodeSpan(snap.inputPath)}`);
  }
  if (snap.packageName !== null && snap.packageVersion !== null) {
    lines.push(`- **Package**: ${sanitizeMdCodeSpan(`${snap.packageName}@${snap.packageVersion}`)}`);
  }
  if (snap.receiptMode !== null) {
    lines.push(`- **Receipt Mode**: ${sanitizeMdCodeSpan(snap.receiptMode)}`);
  }
  if (snap.smokeIncluded !== null) {
    lines.push(`- **Smoke**: \`${snap.smokeIncluded ? 'PASS' : 'NONE'}\``);
  }
  if (snap.screenshotCount !== null && snap.screenshotCount > 0) {
    lines.push(`- **Screenshots**: \`${snap.screenshotCount}/3\``);
  }
  if (snap.sha256SumsVerified !== null) {
    lines.push(`- **SHA256SUMS**: \`${snap.sha256SumsVerified ? 'PASS' : 'FAIL'}\``);
  }
  if (snap.aggregateSha256 !== null) {
    lines.push(`- **Build SHA-256**: ${sanitizeMdCodeSpan(snap.aggregateSha256)}`);
  }
  if (snap.archiveSha256 !== null) {
    lines.push(`- **Archive SHA-256**: ${sanitizeMdCodeSpan(snap.archiveSha256)}`);
  }
  if (snap.maxBudgetPct !== null) {
    lines.push(`- **Max Budget Threshold**: \`${snap.maxBudgetPct}%\``);
  }

  if (snap.totals !== null) {
    lines.push('');
    lines.push('## Budget Headroom');
    lines.push('');
    lines.push('| Metric | Actual (kB) | Ceiling (kB) | Headroom (kB) | Utilization | Status |');
    lines.push('| --- | ---: | ---: | ---: | ---: | --- |');
    const pushMdRow = (
      label: string,
      m: { readonly head: string; readonly limit: string; readonly headroom: string; readonly util: string; readonly over: boolean },
    ): void => {
      lines.push(
        `| ${label} | ${m.head} | ${m.limit} | ${m.headroom} | ${m.util} | \`${m.over ? 'OVER' : 'OK'}\` |`,
      );
    };
    pushMdRow('JS Raw', snap.totals.jsRaw);
    pushMdRow('JS Gzip9', snap.totals.jsGzip);
    pushMdRow('CSS Raw', snap.totals.cssRaw);
    pushMdRow('CSS Gzip9', snap.totals.cssGzip);
  }

  if (snap.chunks.length > 0) {
    lines.push('');
    lines.push(`## JS Chunks (sorted by ${sanitizeMdPlainText(snap.sort)})`);
    lines.push('');
    lines.push('| Chunk | Raw (kB) | Max Raw (kB) | Gzip9 (kB) | Max Gzip9 (kB) | Peak Util | Status |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const c of snap.chunks) {
      lines.push(
        `| ${sanitizeMdTableCodeCell(c.chunkName)} | ${c.rawKb} | ${c.maxRawKb} | ${c.gzipKb} | ${c.maxGzipKb} | ${c.peakUtil} | \`${c.overBudget ? 'OVER' : 'OK'}\` |`,
      );
    }
  }

  const redactMdText = (raw: string): string => {
    if (includeInputPath) {
      return raw;
    }
    let out = raw;
    const inputPath = snap.inputPath;
    if (inputPath.length > 0) {
      const variants: string[] = [inputPath];
      const posix = inputPath.replace(/\\/g, '/');
      if (posix !== inputPath) {
        variants.push(posix);
      }
      const win = inputPath.replace(/\//g, '\\');
      if (win !== inputPath && win !== posix) {
        variants.push(win);
      }
      variants.sort((a, b) => b.length - a.length);
      const caseInsensitive = process.platform === 'win32' || /^[A-Za-z]:[\\/]/.test(inputPath);
      for (const needle of variants) {
        if (caseInsensitive) {
          const lowerNeedle = needle.toLowerCase();
          const lowerOut = out.toLowerCase();
          let idx = lowerOut.indexOf(lowerNeedle);
          if (idx === -1) {
            continue;
          }
          let rebuilt = '';
          let cursor = 0;
          while (idx !== -1) {
            rebuilt += out.slice(cursor, idx) + '<target>';
            cursor = idx + needle.length;
            idx = lowerOut.indexOf(lowerNeedle, cursor);
          }
          rebuilt += out.slice(cursor);
          out = rebuilt;
        } else {
          out = out.split(needle).join('<target>');
        }
      }
    }
    // Scrub remaining absolute host paths (quoted/unquoted Windows drive, UNC, or known OS-root POSIX paths)
    // without mangling relative paths (`assets/index.js`), web paths (`"/assets/index.js"`), or ratios (`0.05/10.00 kB`).
    const posixHostPrefix =
      '\\/(?:Users|home|tmp|var|private|etc|opt|srv|usr|mnt|media|Volumes|root|workspace|workspaces|runner|github|builds|app|data|proc|sys|dev|run)\\/';
    out = out.replace(
      new RegExp(`"(?:[A-Za-z]:[\\\\/]|\\\\\\\\|\\/\\/|${posixHostPrefix})[^"\\r\\n]+"`, 'g'),
      '"<host-path>"',
    );
    out = out.replace(
      new RegExp(`'(?:[A-Za-z]:[\\\\/]|\\\\\\\\|\\/\\/|${posixHostPrefix})[^'\\r\\n]+'`, 'g'),
      "'<host-path>'",
    );
    out = out.replace(/(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s"'`),;:]+/g, '<host-path>');
    out = out.replace(/(?<!:)(?:\\\\|\/\/)[^\s"'`),;:]+/g, '<host-path>');
    out = out.replace(
      new RegExp(`(?<![A-Za-z0-9_.:/\\\\])${posixHostPrefix}[A-Za-z0-9._@+\\/-]+`, 'g'),
      '<host-path>',
    );
    return out;
  };

  if (snap.gateChecks.length > 0) {
    lines.push('');
    lines.push('## Gates');
    lines.push('');
    for (const g of snap.gateChecks) {
      lines.push(
        `- \`[${g.ok ? 'PASS' : 'FAIL'}]\` ${sanitizeMdCodeSpan(g.id)}: ${sanitizeMdPlainText(redactMdText(g.message))}`,
      );
    }
  }

  if (snap.errors.length > 0) {
    lines.push('');
    lines.push(`## Errors (${snap.errors.length})`);
    lines.push('');
    for (const err of snap.errors.slice(0, maxErrorItems)) {
      const cleanedErr = sanitizeMdPlainText(redactMdText(err));
      lines.push(`- ${cleanedErr.length > 0 ? cleanedErr : 'n/a'}`);
    }
    if (snap.errors.length > maxErrorItems) {
      lines.push(`- _... (+${snap.errors.length - maxErrorItems} more error(s) omitted)_`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined) {
    return false;
  }
  return pathsEqual(safeRealpath(entryArg), safeRealpath(THIS_FILE));
}

export function wantsJsonOutputFromRawArgs(rawArgs: readonly string[]): boolean {
  if (!isSafeArray(rawArgs)) {
    return false;
  }
  try {
    const rawLen: unknown = rawArgs.length;
    if (typeof rawLen !== 'number' || !Number.isSafeInteger(rawLen) || rawLen < 0 || rawLen > 100_000) {
      return false;
    }
    const len = rawLen;
    for (let i = 0; i < len; i += 1) {
      if (!(i in rawArgs)) {
        continue;
      }
      const arg: unknown = rawArgs[i];
      if (typeof arg !== 'string') {
        continue;
      }
      if (arg === '--json' || arg === '--format=json') {
        return true;
      }
      if (arg === '--format') {
        const next: unknown = i + 1 < len && i + 1 in rawArgs ? rawArgs[i + 1] : undefined;
        if (next === 'json') {
          return true;
        }
        if (typeof next === 'string') {
          i += 1;
        }
        continue;
      }
      if (VALUE_TAKING_INSPECT_FLAGS.has(arg)) {
        i += 1;
      }
    }
  } catch {
    return false;
  }
  return false;
}

function runCli(): void {
  const rawArgs = process.argv.slice(2);
  const wantsJson = wantsJsonOutputFromRawArgs(rawArgs);
  const abortController = new AbortController();
  let receivedSignal: NodeJS.Signals | null = null;
  const onSigInt = (): void => {
    receivedSignal = 'SIGINT';
    abortController.abort();
  };
  const onSigTerm = (): void => {
    receivedSignal = 'SIGTERM';
    abortController.abort();
  };
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  try {
    const cliOptions = parseInspectCliArgs(rawArgs, REPO_ROOT);
    if (cliOptions.help) {
      process.stdout.write(`${formatInspectUsage()}\n`);
      return;
    }

    const report = inspectReleaseArtifact({
      targetPath: cliOptions.targetPath,
      repoRoot: REPO_ROOT,
      sha256FilePath: cliOptions.sha256FilePath,
      bundleDir: cliOptions.bundleDir,
      screenshotsDir: cliOptions.screenshotsDir,
      expectedAggregateSha256: cliOptions.expectedAggregateSha256,
      expectedArchiveSha256: cliOptions.expectedArchiveSha256,
      maxBudgetPct: cliOptions.maxBudgetPct,
      requireFull: cliOptions.requireFull,
      requireSmoke: cliOptions.requireSmoke,
      requireScreenshots: cliOptions.requireScreenshots,
      sort: cliOptions.sort,
      signal: abortController.signal,
    });

    if (cliOptions.format === 'json') {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (cliOptions.format === 'markdown') {
      process.stdout.write(formatInspectMarkdownReport(report));
    } else {
      process.stdout.write(`${formatInspectHumanReport(report)}\n`);
    }

    if (receivedSignal === 'SIGTERM') {
      process.exitCode = 143;
    } else if (receivedSignal === 'SIGINT') {
      process.exitCode = 130;
    } else if (!report.ok) {
      process.exitCode = 1;
    }
  } catch (err: unknown) {
    const message = formatUnknownError(err);
    if (wantsJson) {
      const payload: Record<string, unknown> = { ok: false, error: message, errors: [message] };
      if (receivedSignal !== null) {
        payload['signal'] = receivedSignal;
      }
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      process.stderr.write(`Error: ${message}\n`);
    }
    if (receivedSignal === 'SIGTERM') {
      process.exitCode = 143;
    } else if (receivedSignal === 'SIGINT') {
      process.exitCode = 130;
    } else {
      process.exitCode = 1;
    }
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
  }
}

if (isMainModule()) {
  runCli();
}
