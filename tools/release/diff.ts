import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  DEFAULT_MAX_ARTIFACT_READ_BYTES,
  DEFAULT_RELEASE_BUDGETS,
  MAX_SAFE_CLI_ARGV_LENGTH,
  classifyArtifactKind,
  compareAscii,
  evaluateBuildBudgets,
  extractChunkNameFromPath,
  extractChunkNameFromPathWithSortedKnown,
  findForbiddenSymlinkAncestor,
  formatFiniteFixedNoNegZero,
  formatUnknownError as formatSafeUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  readRegularFileSafeBounded,
  safeReadDenseArray,
  safeReadProp,
  snapshotAndValidateReleaseBudgetConfig,
  validateCliArgv,
  validateWindowsPathSegments,
  verifyBuildOutputFromSnapshot,
} from './build';
import type {
  ArtifactFileEntry,
  ArtifactKind,
  BuildBudgetEvaluation,
  BuildManifest,
  BuildVerificationResult,
  ChunkSizeBudget,
  ReleaseBudgetConfig,
} from './build';
import {
  DEFAULT_MAX_BUNDLE_FILE_BYTES,
  SHA256SUMS_FILENAME,
  verifyReleaseBundleWithManifest,
} from './bundle';
import {
  lookupVerifiedArchiveBinding,
  parseAndValidateDeterministicTarGz,
  type VerifiedArchiveManifestInfo,
} from './pack';
import { MAX_RECEIPT_FILE_BYTES, verifyReleaseReceiptWithManifest } from './verify-receipt';
import type { ReleaseReceiptVerifyReport } from './verify-receipt';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

const BUILD_MANIFEST_FILENAME = 'build-manifest.json';
const BUNDLE_RECEIPT_FILENAME = 'receipt.json';
const BUNDLE_SCREENS_DIR_NAME = 'screens';
const SHA256SUMS_FILENAME_LOWER = SHA256SUMS_FILENAME.toLowerCase();
export const MAX_MANIFEST_FILE_BYTES = 4 * 1024 * 1024; // 4 MiB
export const MAX_ARCHIVE_FILE_BYTES = 64 * 1024 * 1024; // 64 MiB
export { MAX_RECEIPT_FILE_BYTES };

const VALID_ARTIFACT_KINDS: ReadonlySet<string> = new Set<ArtifactKind>([
  'html',
  'js',
  'css',
  'manifest',
  'license',
  'other',
]);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

export type ReleaseInputKind = 'manifest-file' | 'dist-dir' | 'tar-gz' | 'bundle-dir';

export interface LoadManifestOptions {
  readonly maxManifestBytes?: number;
  readonly maxArchiveBytes?: number;
  readonly maxReceiptBytes?: number;
}

export interface LoadedReleaseInput {
  readonly inputPath: string;
  readonly resolvedPath: string;
  readonly inputKind: ReleaseInputKind;
  readonly manifest: BuildManifest;
}

export type ChunkDiffStatus = 'added' | 'removed' | 'regressed' | 'improved' | 'unchanged';

export interface ChunkSizeDiff {
  readonly chunkName: string;
  readonly status: ChunkDiffStatus;
  readonly basePaths: readonly string[];
  readonly headPaths: readonly string[];
  readonly baseRawBytes: number;
  readonly headRawBytes: number;
  readonly deltaRawBytes: number;
  readonly deltaRawDecimalKb: number;
  readonly deltaRawPct: number | null;
  readonly baseGzipBytes: number;
  readonly headGzipBytes: number;
  readonly deltaGzipBytes: number;
  readonly deltaGzipDecimalKb: number;
  readonly deltaGzipPct: number | null;
  readonly rawBudgetBytes: number;
  readonly gzipBudgetBytes: number;
  readonly rawHeadroomBytes: number;
  readonly gzipHeadroomBytes: number;
  readonly rawHeadroomDecimalKb: number;
  readonly gzipHeadroomDecimalKb: number;
  readonly isKnownBudget: boolean;
  readonly overBudget: boolean;
}

export type NonJsArtifactKind = Exclude<ArtifactKind, 'js'>;

export interface NonJsFileDiff {
  readonly path: string;
  readonly kind: NonJsArtifactKind;
  readonly status: ChunkDiffStatus;
  readonly baseRawBytes: number;
  readonly headRawBytes: number;
  readonly deltaRawBytes: number;
  readonly deltaRawDecimalKb: number;
  readonly deltaRawPct: number | null;
  readonly baseGzipBytes: number;
  readonly headGzipBytes: number;
  readonly deltaGzipBytes: number;
  readonly deltaGzipDecimalKb: number;
  readonly deltaGzipPct: number | null;
}

export interface CountMetricDiff {
  readonly base: number;
  readonly head: number;
  readonly delta: number;
  readonly deltaPct: number | null;
}

export interface ByteMetricDiff {
  readonly baseBytes: number;
  readonly headBytes: number;
  readonly deltaBytes: number;
  readonly baseDecimalKb: number;
  readonly headDecimalKb: number;
  readonly deltaDecimalKb: number;
  readonly deltaPct: number | null;
}

export interface TotalBudgetHeadroom {
  readonly limitBytes: number;
  readonly limitDecimalKb: number;
  readonly headBytes: number;
  readonly headDecimalKb: number;
  readonly headroomBytes: number;
  readonly headroomDecimalKb: number;
  readonly utilizationPct: number | null;
  readonly overBudget: boolean;
}

export interface TotalsDiff {
  readonly fileCount: CountMetricDiff;
  readonly rawBytes: ByteMetricDiff;
  readonly gzipBytes: ByteMetricDiff;
  readonly jsRawBytes: ByteMetricDiff;
  readonly jsGzipBytes: ByteMetricDiff;
  readonly cssRawBytes: ByteMetricDiff;
  readonly cssGzipBytes: ByteMetricDiff;
  readonly htmlRawBytes: ByteMetricDiff;
  readonly htmlGzipBytes: ByteMetricDiff;
  readonly budgets: {
    readonly jsRaw: TotalBudgetHeadroom;
    readonly jsGzip: TotalBudgetHeadroom;
    readonly cssRaw: TotalBudgetHeadroom;
    readonly cssGzip: TotalBudgetHeadroom;
  };
}

export interface ReleaseDiffThresholds {
  readonly failOnBudget?: boolean;
  readonly maxJsRawDeltaKb?: number | null;
  readonly maxJsGzipDeltaKb?: number | null;
}

export interface ThresholdGateCheck {
  readonly id: 'head-budget' | 'max-js-raw-delta-kb' | 'max-js-gzip-delta-kb';
  readonly ok: boolean;
  readonly actual: number;
  readonly limit: number;
  readonly unit: 'violations' | 'kB';
  readonly message: string;
}

export interface ReleaseDiffGates {
  readonly ok: boolean;
  readonly checks: readonly ThresholdGateCheck[];
  readonly failures: readonly string[];
}

export interface ReleaseDiffSummary {
  readonly addedChunks: number;
  readonly removedChunks: number;
  readonly regressedChunks: number;
  readonly improvedChunks: number;
  readonly unchangedChunks: number;
  readonly overBudgetChunks: number;
}

export interface ManifestMetadataSummary {
  readonly inputPath: string | null;
  readonly inputKind: ReleaseInputKind | null;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly base: string;
  readonly viteVersion: string;
  readonly phaserVersion: string;
  readonly aggregateSha256: string;
}

export interface ReleaseDiffReport {
  readonly ok: boolean;
  readonly base: ManifestMetadataSummary;
  readonly head: ManifestMetadataSummary;
  readonly summary: ReleaseDiffSummary;
  readonly totalsDiff: TotalsDiff;
  readonly chunkDiffs: readonly ChunkSizeDiff[];
  readonly nonJsFileDiffs: readonly NonJsFileDiff[];
  readonly headBudgets: BuildBudgetEvaluation;
  readonly gates: ReleaseDiffGates;
}

export interface DiffManifestOptions {
  readonly budgets?: ReleaseBudgetConfig;
  readonly thresholds?: ReleaseDiffThresholds;
  readonly baseMeta?: {
    readonly inputPath: string;
    readonly inputKind: ReleaseInputKind;
  };
  readonly headMeta?: {
    readonly inputPath: string;
    readonly inputKind: ReleaseInputKind;
  };
}

export type DiffOutputFormat = 'human' | 'json' | 'markdown';

export interface FormatDiffMarkdownOptions {
  readonly includeInputPaths?: boolean;
  readonly includeUnchangedChunks?: boolean;
  readonly includeNonJs?: boolean;
}

export interface DiffCliOptions {
  readonly basePath: string | null;
  readonly headPath: string;
  readonly failOnBudget: boolean;
  readonly maxJsRawDeltaKb: number | null;
  readonly maxJsGzipDeltaKb: number | null;
  readonly format: DiffOutputFormat;
  readonly json: boolean;
  readonly help: boolean;
}

export interface PreVerifiedHeadArchiveHint {
  readonly archiveSha256: string;
  readonly verifiedManifest: VerifiedArchiveManifestInfo;
}

export interface RunReleaseDiffOptions {
  readonly basePath: string | null;
  readonly headPath?: string;
  readonly failOnBudget?: boolean;
  readonly maxJsRawDeltaKb?: number | null;
  readonly maxJsGzipDeltaKb?: number | null;
  readonly budgets?: ReleaseBudgetConfig;
  readonly maxManifestBytes?: number;
  readonly maxArchiveBytes?: number;
  readonly maxReceiptBytes?: number;
  readonly preVerifiedHeadArchive?: PreVerifiedHeadArchiveHint;
}

interface AggregatedJsChunk {
  readonly displayName: string;
  rawBytes: number;
  gzipBytes: number;
  readonly paths: string[];
  readonly isExtracted: boolean;
}

interface AggregatedNonJsFile {
  kind: NonJsArtifactKind;
  rawBytes: number;
  gzipBytes: number;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function toDecimalKb(bytes: number): number {
  return normalizeZero(Math.round((bytes / 1000) * 100) / 100);
}

export function computeDeltaPct(base: number, delta: number): number | null {
  if (base === 0) {
    return null;
  }
  const scaled = (delta / base) * 10_000;
  if (!Number.isFinite(scaled)) {
    return null;
  }
  return normalizeZero(Math.round(scaled) / 100);
}

function sha256Hex(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function toPosixRelative(fromDir: string, targetPath: string): string {
  return path.relative(fromDir, targetPath).split(path.sep).join('/');
}

function computeUtilizationPct(actual: number, limit: number): number | null {
  if (limit <= 0) {
    return actual === 0 ? 0 : null;
  }
  const scaled = (actual / limit) * 10_000;
  if (!Number.isFinite(scaled)) {
    return null;
  }
  return normalizeZero(Math.round(scaled) / 100);
}

function hasOwn(obj: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function getOwn(obj: Readonly<Record<string, unknown>>, key: string): unknown {
  try {
    return hasOwn(obj, key) ? obj[key] : undefined;
  } catch (err: unknown) {
    throw new Error(`Invalid property "${key}": failed reading property (${formatSafeUnknownError(err)}).`);
  }
}

function normalizeLeadingDotSlash(ref: string): string {
  let out = ref;
  while (out.startsWith('./')) {
    out = out.slice(2);
  }
  return out;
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

function isStrictSubpath(parent: string, child: string): boolean {
  const normParent = normalizePathForCompare(parent);
  const normChild = normalizePathForCompare(child);
  if (normParent === normChild) {
    return false;
  }
  const prefix = normParent.endsWith(path.sep) ? normParent : `${normParent}${path.sep}`;
  return normChild.startsWith(prefix);
}

function resolveStrictRealpath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  return typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(resolved)
    : fs.realpathSync(resolved);
}

function safeRealpath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    try {
      return fs.realpathSync(resolved);
    } catch {
      return resolved;
    }
  }
}

function assertSafeDiffWindowsPath(
  rawOrResolved: string,
  displayLabel: string,
  contextLabel: string,
): void {
  const winErr = validateWindowsPathSegments(rawOrResolved, displayLabel, contextLabel);
  if (winErr !== null) {
    throw new Error(winErr);
  }
}

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function formatUnknownError(err: unknown): string {
  return formatSafeUnknownError(err);
}

function decodeStrictUtf8(buffer: Buffer, label: string): string {
  try {
    return STRICT_UTF8_DECODER.decode(buffer);
  } catch (err: unknown) {
    throw new Error(`${label} is not valid UTF-8: ${formatUnknownError(err)}`);
  }
}

function assertPositiveSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer.`);
  }
  return value;
}

function assertNonNegSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
  return normalizeZero(value);
}

function assertNonNegFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite non-negative number.`);
  }
  return normalizeZero(value);
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value;
}

function addSafeInt(acc: number, delta: number, label: string): number {
  const next = acc + delta;
  if (!Number.isSafeInteger(next)) {
    throw new Error(`${label} overflows safe integer bounds.`);
  }
  return next;
}

function assertValidManifestPath(value: unknown, label: string): {
  readonly rawPath: string;
  readonly normalizedPath: string;
} {
  const str = assertNonEmptyString(value, label);
  if (str.trim() !== str || /[\x00-\x1f\x7f]/.test(str) || str.includes('\\')) {
    throw new Error(
      `${label} contains forbidden leading/trailing whitespace, control characters, or backslashes.`,
    );
  }
  if (str.startsWith('/') || /^[A-Za-z]:/.test(str) || str.endsWith('/')) {
    throw new Error(`${label} "${str}" must be a relative file path without leading/trailing slash or drive prefix.`);
  }
  const normalizedPath = normalizeLeadingDotSlash(str);
  if (normalizedPath.length === 0 || normalizedPath.startsWith('/') || /^[A-Za-z]:/.test(normalizedPath)) {
    throw new Error(`${label} "${str}" normalizes to an empty or invalid path.`);
  }
  const segments = normalizedPath.split('/');
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new Error(`${label} "${str}" contains invalid path segment "${seg}".`);
    }
  }
  if (normalizedPath.toLowerCase() === BUILD_MANIFEST_FILENAME) {
    throw new Error(`${label} must not declare "${BUILD_MANIFEST_FILENAME}" inside files[].`);
  }
  return { rawPath: str, normalizedPath };
}

export function validateBuildManifest(value: unknown, label: string = 'build-manifest.json'): BuildManifest {
  if (!isPlainObject(value)) {
    throw new Error(`${label} root must be a plain JSON object.`);
  }
  if (getOwn(value, 'schemaVersion') !== 1) {
    throw new Error(`${label} schemaVersion must be 1.`);
  }

  const packageName = assertNonEmptyString(getOwn(value, 'packageName'), `${label} packageName`);
  const packageVersion = assertNonEmptyString(getOwn(value, 'packageVersion'), `${label} packageVersion`);
  const base = assertNonEmptyString(getOwn(value, 'base'), `${label} base`);
  const phaserVersion = assertNonEmptyString(getOwn(value, 'phaserVersion'), `${label} phaserVersion`);
  const viteVersion = assertNonEmptyString(getOwn(value, 'viteVersion'), `${label} viteVersion`);

  const rawEntry = getOwn(value, 'entry');
  if (!isPlainObject(rawEntry)) {
    throw new Error(`${label} missing valid entry object.`);
  }
  if (getOwn(rawEntry, 'html') !== 'index.html') {
    throw new Error(`${label} entry.html must be "index.html".`);
  }
  const validateStringArray = (rawArr: unknown, fieldLabel: string): readonly string[] => {
    const entries = safeReadDenseArray(rawArr, fieldLabel);
    const out: string[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const item = assertNonEmptyString(entries[i], `${fieldLabel}[${i}]`);
      if (item.trim() !== item || /[\x00-\x1f\x7f]/.test(item) || item.includes('\\')) {
        throw new Error(`${fieldLabel}[${i}] contains forbidden whitespace, control chars, or backslashes.`);
      }
      out.push(item);
    }
    return out;
  };
  const scripts = validateStringArray(getOwn(rawEntry, 'scripts'), `${label} entry.scripts`);
  const stylesheets = validateStringArray(getOwn(rawEntry, 'stylesheets'), `${label} entry.stylesheets`);

  const rawAggregateSha = getOwn(value, 'aggregateSha256');
  if (typeof rawAggregateSha !== 'string' || !SHA256_HEX_RE.test(rawAggregateSha)) {
    throw new Error(`${label} missing valid 64-char lowercase hex aggregateSha256.`);
  }

  const rawTotals = getOwn(value, 'totals');
  if (!isPlainObject(rawTotals)) {
    throw new Error(`${label} missing plain totals object.`);
  }
  const totals = {
    fileCount: assertNonNegSafeInt(getOwn(rawTotals, 'fileCount'), `${label} totals.fileCount`),
    rawBytes: assertNonNegSafeInt(getOwn(rawTotals, 'rawBytes'), `${label} totals.rawBytes`),
    decimalKb: assertNonNegFiniteNumber(getOwn(rawTotals, 'decimalKb'), `${label} totals.decimalKb`),
    gzipBytes: assertNonNegSafeInt(getOwn(rawTotals, 'gzipBytes'), `${label} totals.gzipBytes`),
    gzipDecimalKb: assertNonNegFiniteNumber(
      getOwn(rawTotals, 'gzipDecimalKb'),
      `${label} totals.gzipDecimalKb`,
    ),
    jsRawBytes: assertNonNegSafeInt(getOwn(rawTotals, 'jsRawBytes'), `${label} totals.jsRawBytes`),
    jsGzipBytes: assertNonNegSafeInt(getOwn(rawTotals, 'jsGzipBytes'), `${label} totals.jsGzipBytes`),
    cssRawBytes: assertNonNegSafeInt(getOwn(rawTotals, 'cssRawBytes'), `${label} totals.cssRawBytes`),
    cssGzipBytes: assertNonNegSafeInt(getOwn(rawTotals, 'cssGzipBytes'), `${label} totals.cssGzipBytes`),
    htmlRawBytes: assertNonNegSafeInt(getOwn(rawTotals, 'htmlRawBytes'), `${label} totals.htmlRawBytes`),
    htmlGzipBytes: assertNonNegSafeInt(getOwn(rawTotals, 'htmlGzipBytes'), `${label} totals.htmlGzipBytes`),
  };

  const rawFiles = safeReadDenseArray(getOwn(value, 'files'), `${label} files`);
  if (rawFiles.length === 0) {
    throw new Error(`${label} missing non-empty files[] array.`);
  }

  const files: ArtifactFileEntry[] = [];
  const seenNormalized = new Set<string>();
  const seenLower = new Set<string>();
  const aggregateHasher = crypto.createHash('sha256');

  let calcRawBytes = 0;
  let calcGzipBytes = 0;
  let calcJsRawBytes = 0;
  let calcJsGzipBytes = 0;
  let calcCssRawBytes = 0;
  let calcCssGzipBytes = 0;
  let calcHtmlRawBytes = 0;
  let calcHtmlGzipBytes = 0;

  for (let i = 0; i < rawFiles.length; i += 1) {
    const item: unknown = rawFiles[i];
    if (!isPlainObject(item)) {
      throw new Error(`${label} files[${i}] must be a plain object.`);
    }
    const { rawPath: filePath, normalizedPath } = assertValidManifestPath(
      getOwn(item, 'path'),
      `${label} files[${i}].path`,
    );
    const lowerNorm = normalizedPath.toLowerCase();
    if (seenNormalized.has(normalizedPath)) {
      throw new Error(`${label} files[${i}].path duplicates normalized path "${normalizedPath}".`);
    }
    if (seenLower.has(lowerNorm)) {
      throw new Error(`${label} files[${i}].path has case-insensitive duplicate "${normalizedPath}".`);
    }
    seenNormalized.add(normalizedPath);
    seenLower.add(lowerNorm);

    const rawKind = getOwn(item, 'kind');
    if (typeof rawKind !== 'string' || !VALID_ARTIFACT_KINDS.has(rawKind)) {
      throw new Error(`${label} files[${i}].kind is invalid.`);
    }
    const kind = rawKind as ArtifactKind;
    const expectedKind = classifyArtifactKind(normalizedPath);
    if (kind !== expectedKind) {
      throw new Error(
        `${label} files[${i}].kind mismatch for "${filePath}": declared="${kind}", expected="${expectedKind}".`,
      );
    }

    const rawBytes = assertNonNegSafeInt(getOwn(item, 'rawBytes'), `${label} files[${i}].rawBytes`);
    const gzipBytes = assertNonNegSafeInt(getOwn(item, 'gzipBytes'), `${label} files[${i}].gzipBytes`);
    const decimalKb = assertNonNegFiniteNumber(getOwn(item, 'decimalKb'), `${label} files[${i}].decimalKb`);
    const gzipDecimalKb = assertNonNegFiniteNumber(
      getOwn(item, 'gzipDecimalKb'),
      `${label} files[${i}].gzipDecimalKb`,
    );
    const expectedDecimalKb = toDecimalKb(rawBytes);
    if (decimalKb !== expectedDecimalKb) {
      throw new Error(
        `${label} files[${i}].decimalKb mismatch for "${filePath}": declared=${decimalKb}, expected=${expectedDecimalKb}.`,
      );
    }
    const expectedGzipDecimalKb = toDecimalKb(gzipBytes);
    if (gzipDecimalKb !== expectedGzipDecimalKb) {
      throw new Error(
        `${label} files[${i}].gzipDecimalKb mismatch for "${filePath}": declared=${gzipDecimalKb}, expected=${expectedGzipDecimalKb}.`,
      );
    }

    const rawSha = getOwn(item, 'sha256');
    if (typeof rawSha !== 'string' || !SHA256_HEX_RE.test(rawSha)) {
      throw new Error(`${label} files[${i}].sha256 must be a 64-char lowercase hex string.`);
    }

    calcRawBytes = addSafeInt(calcRawBytes, rawBytes, `${label} totals.rawBytes`);
    calcGzipBytes = addSafeInt(calcGzipBytes, gzipBytes, `${label} totals.gzipBytes`);
    if (kind === 'js') {
      calcJsRawBytes = addSafeInt(calcJsRawBytes, rawBytes, `${label} totals.jsRawBytes`);
      calcJsGzipBytes = addSafeInt(calcJsGzipBytes, gzipBytes, `${label} totals.jsGzipBytes`);
    } else if (kind === 'css') {
      calcCssRawBytes = addSafeInt(calcCssRawBytes, rawBytes, `${label} totals.cssRawBytes`);
      calcCssGzipBytes = addSafeInt(calcCssGzipBytes, gzipBytes, `${label} totals.cssGzipBytes`);
    } else if (kind === 'html') {
      calcHtmlRawBytes = addSafeInt(calcHtmlRawBytes, rawBytes, `${label} totals.htmlRawBytes`);
      calcHtmlGzipBytes = addSafeInt(calcHtmlGzipBytes, gzipBytes, `${label} totals.htmlGzipBytes`);
    }

    aggregateHasher.update(`${filePath}\0${rawBytes}\0${rawSha}\n`, 'utf8');

    files.push({
      path: filePath,
      kind,
      rawBytes,
      decimalKb,
      gzipBytes,
      gzipDecimalKb,
      sha256: rawSha,
    });
  }

  const assertTotalMatches = (field: string, declared: number, computed: number): void => {
    if (declared !== computed) {
      throw new Error(
        `${label} totals.${field} mismatch: declared=${declared}, computed from files[]=${computed}.`,
      );
    }
  };
  assertTotalMatches('fileCount', totals.fileCount, files.length);
  assertTotalMatches('rawBytes', totals.rawBytes, calcRawBytes);
  assertTotalMatches('decimalKb', totals.decimalKb, toDecimalKb(calcRawBytes));
  assertTotalMatches('gzipBytes', totals.gzipBytes, calcGzipBytes);
  assertTotalMatches('gzipDecimalKb', totals.gzipDecimalKb, toDecimalKb(calcGzipBytes));
  assertTotalMatches('jsRawBytes', totals.jsRawBytes, calcJsRawBytes);
  assertTotalMatches('jsGzipBytes', totals.jsGzipBytes, calcJsGzipBytes);
  assertTotalMatches('cssRawBytes', totals.cssRawBytes, calcCssRawBytes);
  assertTotalMatches('cssGzipBytes', totals.cssGzipBytes, calcCssGzipBytes);
  assertTotalMatches('htmlRawBytes', totals.htmlRawBytes, calcHtmlRawBytes);
  assertTotalMatches('htmlGzipBytes', totals.htmlGzipBytes, calcHtmlGzipBytes);

  const computedAggregateSha = aggregateHasher.digest('hex');
  if (computedAggregateSha !== rawAggregateSha) {
    throw new Error(
      `${label} aggregateSha256 mismatch: declared=${rawAggregateSha}, computed=${computedAggregateSha}.`,
    );
  }

  return {
    schemaVersion: 1,
    packageName,
    packageVersion,
    base,
    phaserVersion,
    viteVersion,
    entry: {
      html: 'index.html',
      scripts,
      stylesheets,
    },
    totals,
    files,
    aggregateSha256: rawAggregateSha,
  };
}

interface ActualPayloadEntry {
  readonly path: string;
  readonly rawBytes: number;
  readonly content?: Buffer;
  readonly sha256: string;
  readonly gzipBytes?: number;
}

function verifyActualEntriesAgainstManifest(
  manifest: BuildManifest,
  actualByPath: ReadonlyMap<string, ActualPayloadEntry>,
  sourceLabel: string,
): void {
  const declaredPaths = new Set<string>();
  let prevPath: string | null = null;

  for (const file of manifest.files) {
    const normPath = normalizeLeadingDotSlash(file.path);
    if (file.path !== normPath) {
      throw new Error(
        `${sourceLabel}: build-manifest.json files[] path "${file.path}" must be canonical without leading "./".`,
      );
    }
    if (prevPath !== null && compareAscii(prevPath, file.path) >= 0) {
      throw new Error(
        `${sourceLabel}: build-manifest.json files[] is not strictly ASCII-sorted at "${file.path}".`,
      );
    }
    prevPath = file.path;
    declaredPaths.add(file.path);

    const actual = actualByPath.get(file.path);
    if (actual === undefined) {
      throw new Error(
        `${sourceLabel}: file declared in build-manifest.json is missing from payload: "${file.path}".`,
      );
    }
    if (actual.rawBytes !== file.rawBytes) {
      throw new Error(
        `${sourceLabel}: raw byte size mismatch for "${normPath}": manifest=${file.rawBytes}, actual=${actual.rawBytes}.`,
      );
    }
    const actualSha = actual.sha256;
    if (actualSha !== file.sha256) {
      throw new Error(
        `${sourceLabel}: SHA-256 mismatch for "${normPath}": manifest=${file.sha256}, actual=${actualSha}.`,
      );
    }
    const actualGzipBytes =
      actual.gzipBytes !== undefined
        ? actual.gzipBytes
        : zlib.gzipSync(actual.content!, { level: 9 }).byteLength;
    if (actualGzipBytes !== file.gzipBytes) {
      throw new Error(
        `${sourceLabel}: gzip9 byte size mismatch for "${normPath}": manifest=${file.gzipBytes}, actual=${actualGzipBytes}.`,
      );
    }
  }

  for (const actualPath of Array.from(actualByPath.keys()).sort(compareAscii)) {
    if (actualPath === BUILD_MANIFEST_FILENAME) {
      continue;
    }
    if (!declaredPaths.has(actualPath)) {
      throw new Error(
        `${sourceLabel}: untracked file present in payload but absent from build-manifest.json: "${actualPath}".`,
      );
    }
  }
}

function collectReleaseDirPayloads(
  resolvedDir: string,
  maxTotalBytes: number,
): {
  readonly hasExactManifestName: boolean;
  readonly entries: Map<string, ActualPayloadEntry>;
} {
  let hasExactManifestName = false;
  const entries = new Map<string, ActualPayloadEntry>();
  const seenLower = new Set<string>();
  let cumulativeBytes = 0;

  const walk = (currentDir: string, isRoot: boolean): void => {
    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err: unknown) {
      const msg = formatUnknownError(err);
      throw new Error(`Failed to read release directory "${currentDir}": ${msg}`);
    }
    dirEntries.sort((a, b) => compareAscii(a.name, b.name));

    for (const dirent of dirEntries) {
      const absPath = path.join(currentDir, dirent.name);
      let entryStat: fs.BigIntStats;
      try {
        entryStat = fs.lstatSync(absPath, { bigint: true });
      } catch (err: unknown) {
        const msg = formatUnknownError(err);
        throw new Error(`Failed to inspect "${absPath}" inside release directory: ${msg}`);
      }
      if (entryStat.isSymbolicLink()) {
        throw new Error(
          `Symbolic link is forbidden inside release directory "${resolvedDir}": "${toPosixRelative(resolvedDir, absPath)}".`,
        );
      }
      if (entryStat.isDirectory()) {
        walk(absPath, false);
        continue;
      }
      if (!entryStat.isFile()) {
        throw new Error(
          `Non-regular entry is forbidden inside release directory "${resolvedDir}": "${toPosixRelative(resolvedDir, absPath)}".`,
        );
      }

      const relPosix = toPosixRelative(resolvedDir, absPath);
      const lowerRel = relPosix.toLowerCase();
      if (seenLower.has(lowerRel)) {
        throw new Error(
          `Case-insensitive path collision inside release directory "${resolvedDir}": "${relPosix}".`,
        );
      }
      seenLower.add(lowerRel);

      if (isRoot && lowerRel === BUILD_MANIFEST_FILENAME) {
        if (dirent.name !== BUILD_MANIFEST_FILENAME) {
          throw new Error(
            `Release directory "${resolvedDir}" contains mis-cased "${dirent.name}" (expected exact "${BUILD_MANIFEST_FILENAME}").`,
          );
        }
        hasExactManifestName = true;
        continue;
      }

      const remainingBytes = maxTotalBytes - cumulativeBytes;
      const preSize = Number(entryStat.size);
      if (!Number.isSafeInteger(preSize) || preSize < 0 || preSize > remainingBytes) {
        throw new Error(
          `Release directory "${resolvedDir}" total payload (${cumulativeBytes + (Number.isSafeInteger(preSize) ? preSize : maxTotalBytes + 1)} B) exceeds safety cap (${maxTotalBytes} B).`,
        );
      }
      const readRes = readRegularFileSafeBounded({
        filePath: absPath,
        maxBytes: remainingBytes,
        minBytes: 0,
        label: `Release file "${relPosix}"`,
        expectedStat: entryStat,
      });
      if (!readRes.ok) {
        throw new Error(readRes.error);
      }
      const content = readRes.buffer;
      cumulativeBytes += content.byteLength;
      if (cumulativeBytes > maxTotalBytes) {
        throw new Error(
          `Release directory "${resolvedDir}" total payload (${cumulativeBytes} B) exceeds safety cap (${maxTotalBytes} B).`,
        );
      }
      const sha256 = sha256Hex(content);
      const gzipBytes = zlib.gzipSync(content, { level: 9 }).byteLength;
      entries.set(relPosix, {
        path: relPosix,
        rawBytes: content.byteLength,
        sha256,
        gzipBytes,
      });
    }
  };

  walk(resolvedDir, true);
  return { hasExactManifestName, entries };
}

export interface SinglePassDistInspectResult {
  readonly buildVerification: BuildVerificationResult;
  readonly manifest: BuildManifest | null;
  readonly manifestErrors: readonly string[];
}

const INSPECT_DIST_REQUIRED_TEXT_FILES: ReadonlySet<string> = new Set([
  'index.html',
  '.vite/manifest.json',
  '.vite/license.md',
]);

export function verifyAndLoadDistDirForInspect(
  rawDir: string,
  options?: LoadManifestOptions,
): SinglePassDistInspectResult {
  if (typeof rawDir !== 'string' || rawDir.trim().length === 0 || CONTROL_CHARS_RE.test(rawDir)) {
    throw new Error(
      `Invalid release directory "${formatUntrustedValue(rawDir)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  const rawOptions: unknown = options;
  if (rawOptions !== undefined && !isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid load options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  assertSafeDiffWindowsPath(rawDir, rawDir, 'release directory');
  const resolvedDir = path.resolve(rawDir);
  assertSafeDiffWindowsPath(resolvedDir, rawDir, 'release directory');

  const rawMaxManifestBytes: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'maxManifestBytes', 'load options.maxManifestBytes')
      : undefined;
  const rawMaxArchiveBytes: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'maxArchiveBytes', 'load options.maxArchiveBytes')
      : undefined;
  const rawMaxReceiptBytes: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'maxReceiptBytes', 'load options.maxReceiptBytes')
      : undefined;
  const maxManifestBytes =
    rawMaxManifestBytes !== undefined
      ? assertPositiveSafeInt(rawMaxManifestBytes, 'maxManifestBytes')
      : MAX_MANIFEST_FILE_BYTES;
  const maxArchiveBytes =
    rawMaxArchiveBytes !== undefined
      ? assertPositiveSafeInt(rawMaxArchiveBytes, 'maxArchiveBytes')
      : MAX_ARCHIVE_FILE_BYTES;
  if (rawMaxReceiptBytes !== undefined) {
    assertPositiveSafeInt(rawMaxReceiptBytes, 'maxReceiptBytes');
  }

  const buildPreErrors: string[] = [];
  const manifestErrors: string[] = [];
  const exactDiskFiles = new Set<string>();
  const verifiedRegularFileSizes = new Map<string, number>();
  const digestsByPath = new Map<string, ActualPayloadEntry>();
  const seenLower = new Set<string>();
  const capturedText = new Map<string, string>();
  const capturedTextReadFailed = new Set<string>();

  const ancestorCheck = findForbiddenSymlinkAncestor(resolvedDir);
  if (ancestorCheck.kind === 'symlink') {
    const msg = `Build output directory "${resolvedDir}" traverses forbidden symlink ancestor "${ancestorCheck.ancestor}".`;
    return {
      buildVerification: { ok: false, errors: [msg], scripts: [], stylesheets: [] },
      manifest: null,
      manifestErrors: [],
    };
  }
  if (ancestorCheck.kind === 'error') {
    const msg = `Failed to inspect build output ancestor "${ancestorCheck.ancestor}": ${ancestorCheck.message}`;
    return {
      buildVerification: { ok: false, errors: [msg], scripts: [], stylesheets: [] },
      manifest: null,
      manifestErrors: [],
    };
  }
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedDir);
  } catch {
    const msg = `Build output directory does not exist: "${resolvedDir}".`;
    return {
      buildVerification: { ok: false, errors: [msg], scripts: [], stylesheets: [] },
      manifest: null,
      manifestErrors: [],
    };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    const msg = `Build output path is not a regular directory: "${resolvedDir}".`;
    return {
      buildVerification: { ok: false, errors: [msg], scripts: [], stylesheets: [] },
      manifest: null,
      manifestErrors: [],
    };
  }
  let realOutDir: string;
  try {
    realOutDir = resolveStrictRealpath(resolvedDir);
  } catch (err: unknown) {
    const msg = `Failed to resolve canonical path for "${resolvedDir}": ${formatUnknownError(err)}`;
    return {
      buildVerification: { ok: false, errors: [msg], scripts: [], stylesheets: [] },
      manifest: null,
      manifestErrors: [],
    };
  }

  let allDirsReadable = true;
  let hasExactManifest = false;
  let manifest: BuildManifest | null = null;
  let cumulativeBytes = 0;
  let payloadCapExceeded = false;

  const walk = (currentDir: string, isRoot: boolean): void => {
    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err: unknown) {
      const relDir = toPosixRelative(resolvedDir, currentDir) || '.';
      buildPreErrors.push(`Failed to read directory "${relDir}": ${formatUnknownError(err)}`);
      allDirsReadable = false;
      return;
    }
    dirEntries.sort((a, b) => compareAscii(a.name, b.name));

    // At root level, validate build-manifest.json upfront BEFORE walking subdirectories/assets so
    // missing/corrupt/oversized manifests avoid eager sha256/gzipSync(level: 9) work over assets/*.
    if (isRoot) {
      const manifestIdx = dirEntries.findIndex(
        (d) => d.name.toLowerCase() === BUILD_MANIFEST_FILENAME,
      );
      if (manifestIdx > 0) {
        const [manifestDirent] = dirEntries.splice(manifestIdx, 1);
        if (manifestDirent !== undefined) {
          dirEntries.unshift(manifestDirent);
        }
      }
      if (manifestIdx === -1) {
        manifestErrors.push(
          `Release directory "${resolvedDir}" is missing required "${BUILD_MANIFEST_FILENAME}".`,
        );
      }
    }

    for (const dirent of dirEntries) {
      const absPath = path.join(currentDir, dirent.name);
      const relPosix = toPosixRelative(resolvedDir, absPath);
      let entryStat: fs.BigIntStats;
      try {
        entryStat = fs.lstatSync(absPath, { bigint: true });
      } catch (err: unknown) {
        buildPreErrors.push(`Failed to inspect "${relPosix}": ${formatUnknownError(err)}`);
        continue;
      }

      if (entryStat.isSymbolicLink()) {
        buildPreErrors.push(`Symlink is forbidden inside build output: "${relPosix}".`);
        continue;
      }
      if (entryStat.isDirectory()) {
        walk(absPath, false);
        continue;
      }
      if (!entryStat.isFile()) {
        buildPreErrors.push(`Non-regular filesystem entry is forbidden inside build output: "${relPosix}".`);
        continue;
      }

      exactDiskFiles.add(relPosix);
      const preSize = Number(entryStat.size);
      if (entryStat.size === 0n) {
        buildPreErrors.push(`Zero-byte file is forbidden inside build output: "${relPosix}".`);
      }

      const lowerRel = relPosix.toLowerCase();
      if (seenLower.has(lowerRel)) {
        manifestErrors.push(
          `Case-insensitive path collision inside release directory "${resolvedDir}": "${relPosix}".`,
        );
      } else {
        seenLower.add(lowerRel);
      }

      if (isRoot && lowerRel === BUNDLE_RECEIPT_FILENAME) {
        manifestErrors.push(
          `Release directory "${resolvedDir}" is ambiguous: contains both "${BUILD_MANIFEST_FILENAME}" and "${dirent.name}".`,
        );
      }

      if (isRoot && lowerRel === BUILD_MANIFEST_FILENAME) {
        if (dirent.name !== BUILD_MANIFEST_FILENAME) {
          manifestErrors.push(
            `Release directory "${resolvedDir}" contains mis-cased "${dirent.name}" (expected exact "${BUILD_MANIFEST_FILENAME}").`,
          );
          continue;
        }
        hasExactManifest = true;
        if (!Number.isSafeInteger(preSize) || preSize <= 0 || preSize > maxManifestBytes) {
          manifestErrors.push(
            `Manifest file "${absPath}" size ${entryStat.size.toString()} B is outside allowed bounds (1..${maxManifestBytes} B).`,
          );
          continue;
        }
        const mRead = readRegularFileSafeBounded({
          filePath: absPath,
          maxBytes: maxManifestBytes,
          minBytes: 1,
          label: `Manifest file "${absPath}"`,
          expectedStat: entryStat,
        });
        if (!mRead.ok) {
          manifestErrors.push(mRead.error);
          continue;
        }
        verifiedRegularFileSizes.set(relPosix, mRead.buffer.byteLength);
        try {
          manifest = parseBuildManifestJson(decodeStrictUtf8(mRead.buffer, absPath), absPath);
        } catch (err: unknown) {
          manifestErrors.push(formatUnknownError(err));
        }
        continue;
      }

      const isRequiredText = INSPECT_DIST_REQUIRED_TEXT_FILES.has(relPosix);
      const needManifestDigests = manifest !== null && manifestErrors.length === 0;

      if (!needManifestDigests && !isRequiredText) {
        verifiedRegularFileSizes.set(relPosix, Number.isSafeInteger(preSize) ? preSize : 0);
        continue;
      }

      if (needManifestDigests && payloadCapExceeded) {
        if (isRequiredText) {
          buildPreErrors.push(
            `Failed to read required file ${relPosix}: release directory total payload exceeds safety cap (${maxArchiveBytes} B).`,
          );
          capturedTextReadFailed.add(relPosix);
        }
        verifiedRegularFileSizes.set(relPosix, Number.isSafeInteger(preSize) ? preSize : 0);
        continue;
      }
      const remainingBytes = needManifestDigests
        ? maxArchiveBytes - cumulativeBytes
        : Math.min(DEFAULT_MAX_ARTIFACT_READ_BYTES, maxArchiveBytes);
      if (!Number.isSafeInteger(preSize) || preSize < 0 || preSize > remainingBytes) {
        if (needManifestDigests) {
          payloadCapExceeded = true;
          manifestErrors.push(
            `Release directory "${resolvedDir}" total payload (${cumulativeBytes + (Number.isSafeInteger(preSize) ? preSize : maxArchiveBytes + 1)} B) exceeds safety cap (${maxArchiveBytes} B).`,
          );
        }
        if (isRequiredText) {
          buildPreErrors.push(
            `Failed to read required file ${relPosix}: ${relPosix} (${entryStat.size.toString()} B) exceeds safety cap (${remainingBytes} B).`,
          );
          capturedTextReadFailed.add(relPosix);
        }
        verifiedRegularFileSizes.set(relPosix, Number.isSafeInteger(preSize) ? preSize : 0);
        continue;
      }
      const readRes = readRegularFileSafeBounded({
        filePath: absPath,
        maxBytes: remainingBytes,
        minBytes: 0,
        label: `Release file "${relPosix}"`,
        expectedStat: entryStat,
      });
      if (!readRes.ok) {
        if (needManifestDigests) {
          manifestErrors.push(readRes.error);
        }
        if (isRequiredText) {
          buildPreErrors.push(`Failed to read required file ${relPosix}: ${readRes.error}`);
          capturedTextReadFailed.add(relPosix);
        }
        continue;
      }
      const content = readRes.buffer;
      verifiedRegularFileSizes.set(relPosix, content.byteLength);
      if (needManifestDigests) {
        cumulativeBytes += content.byteLength;
        if (cumulativeBytes > maxArchiveBytes) {
          payloadCapExceeded = true;
          manifestErrors.push(
            `Release directory "${resolvedDir}" total payload (${cumulativeBytes} B) exceeds safety cap (${maxArchiveBytes} B).`,
          );
          if (isRequiredText) {
            buildPreErrors.push(
              `Failed to read required file ${relPosix}: release directory total payload (${cumulativeBytes} B) exceeds safety cap (${maxArchiveBytes} B).`,
            );
            capturedTextReadFailed.add(relPosix);
          }
          continue;
        }
      }
      if (isRequiredText) {
        if (content.byteLength === 0) {
          buildPreErrors.push(`${relPosix} must not be empty.`);
          capturedTextReadFailed.add(relPosix);
        } else {
          try {
            capturedText.set(relPosix, decodeStrictUtf8(content, relPosix));
          } catch (err: unknown) {
            buildPreErrors.push(`Required file ${relPosix} is not valid UTF-8: ${formatUnknownError(err)}`);
            capturedTextReadFailed.add(relPosix);
          }
        }
      }
      if (needManifestDigests) {
        digestsByPath.set(relPosix, {
          path: relPosix,
          rawBytes: content.byteLength,
          sha256: sha256Hex(content),
          gzipBytes: zlib.gzipSync(content, { level: 9 }).byteLength,
        });
      }
    }
  };

  walk(resolvedDir, true);

  for (const reqLabel of INSPECT_DIST_REQUIRED_TEXT_FILES) {
    if (capturedText.has(reqLabel) || capturedTextReadFailed.has(reqLabel)) {
      continue;
    }
    const lowerReq = reqLabel.toLowerCase();
    let actualOnDisk: string | null = null;
    for (const candidate of exactDiskFiles) {
      if (candidate !== reqLabel && candidate.toLowerCase() === lowerReq) {
        actualOnDisk = candidate;
        break;
      }
    }
    if (actualOnDisk !== null) {
      buildPreErrors.push(
        `Required file "${reqLabel}" has a filename case mismatch against on-disk files (found "${actualOnDisk}").`,
      );
    } else if (!exactDiskFiles.has(reqLabel)) {
      buildPreErrors.push(`Missing required file: ${reqLabel}.`);
    }
  }

  const buildVerification = verifyBuildOutputFromSnapshot({
    resolvedOutDir: resolvedDir,
    realOutDir,
    exactDiskFiles: allDirsReadable ? exactDiskFiles : null,
    verifiedRegularFileSizes,
    indexHtmlContent: capturedText.get('index.html') ?? null,
    viteManifestRaw: capturedText.get('.vite/manifest.json') ?? null,
    licenseText: capturedText.get('.vite/license.md') ?? null,
    preErrors: buildPreErrors,
  });

  if (!hasExactManifest && manifestErrors.length === 0) {
    manifestErrors.push(
      `Release directory "${resolvedDir}" is missing required "${BUILD_MANIFEST_FILENAME}".`,
    );
  }
  if (manifest !== null && manifestErrors.length === 0) {
    try {
      verifyActualEntriesAgainstManifest(manifest, digestsByPath, resolvedDir);
    } catch (err: unknown) {
      manifestErrors.push(formatUnknownError(err));
    }
  }

  return {
    buildVerification,
    manifest,
    manifestErrors,
  };
}

function parseBuildManifestJson(rawJson: string, label: string): BuildManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`${label} is not valid JSON: ${msg}`);
  }
  return validateBuildManifest(parsed, label);
}

function extractAndVerifyManifestFromTarGzBuffer(
  gzBuffer: Buffer,
  archiveLabel: string,
  maxManifestBytes: number,
  maxArchiveBytes: number,
): { readonly manifest: BuildManifest; readonly archivedFileCount: number } {
  const parsedArchive = parseAndValidateDeterministicTarGz(gzBuffer, maxArchiveBytes);
  const actualByPath = new Map<string, ActualPayloadEntry>();
  let manifestEntry: (typeof parsedArchive.files)[number] | undefined;

  for (const entry of parsedArchive.files) {
    if (entry.path.toLowerCase() === BUILD_MANIFEST_FILENAME) {
      if (entry.path !== BUILD_MANIFEST_FILENAME) {
        throw new Error(
          `Release archive "${archiveLabel}" contains mis-cased "${entry.path}" (expected exact "${BUILD_MANIFEST_FILENAME}").`,
        );
      }
      manifestEntry = entry;
      continue;
    }
    actualByPath.set(entry.path, {
      path: entry.path,
      rawBytes: entry.rawBytes,
      content: entry.content,
      sha256: entry.sha256,
    });
  }

  if (manifestEntry === undefined) {
    throw new Error(
      `Release archive "${archiveLabel}" is missing required "${BUILD_MANIFEST_FILENAME}".`,
    );
  }
  if (manifestEntry.rawBytes <= 0 || manifestEntry.rawBytes > maxManifestBytes) {
    throw new Error(
      `Archived "${BUILD_MANIFEST_FILENAME}" inside "${archiveLabel}" size ${manifestEntry.rawBytes} B is outside allowed bounds (1..${maxManifestBytes} B).`,
    );
  }
  const manifestLabel = `${archiveLabel}::${BUILD_MANIFEST_FILENAME}`;
  const manifest = parseBuildManifestJson(
    decodeStrictUtf8(manifestEntry.content, manifestLabel),
    manifestLabel,
  );
  verifyActualEntriesAgainstManifest(manifest, actualByPath, archiveLabel);
  return { manifest, archivedFileCount: parsedArchive.files.length };
}

interface RootDirClassification {
  readonly hasExactBuildManifest: boolean;
  readonly miscasedBuildManifestName: string | null;
  readonly hasExactReceipt: boolean;
  readonly miscasedReceiptName: string | null;
  readonly hasExactSha256Sums: boolean;
  readonly miscasedSha256SumsName: string | null;
}

function classifyReleaseDirRootEntries(entries: readonly string[]): RootDirClassification {
  let hasExactBuildManifest = false;
  let miscasedBuildManifestName: string | null = null;
  let hasExactReceipt = false;
  let miscasedReceiptName: string | null = null;
  let hasExactSha256Sums = false;
  let miscasedSha256SumsName: string | null = null;

  for (const name of entries) {
    const lower = name.toLowerCase();
    if (lower === BUILD_MANIFEST_FILENAME) {
      if (name === BUILD_MANIFEST_FILENAME) {
        hasExactBuildManifest = true;
      } else if (miscasedBuildManifestName === null) {
        miscasedBuildManifestName = name;
      }
    } else if (lower === BUNDLE_RECEIPT_FILENAME) {
      if (name === BUNDLE_RECEIPT_FILENAME) {
        hasExactReceipt = true;
      } else if (miscasedReceiptName === null) {
        miscasedReceiptName = name;
      }
    } else if (lower === SHA256SUMS_FILENAME_LOWER) {
      if (name === SHA256SUMS_FILENAME) {
        hasExactSha256Sums = true;
      } else if (miscasedSha256SumsName === null) {
        miscasedSha256SumsName = name;
      }
    }
  }

  return {
    hasExactBuildManifest,
    miscasedBuildManifestName,
    hasExactReceipt,
    miscasedReceiptName,
    hasExactSha256Sums,
    miscasedSha256SumsName,
  };
}

function loadManifestFromBundleDir(params: {
  readonly inputPath: string;
  readonly resolvedPath: string;
  readonly hasExactSha256Sums: boolean;
  readonly miscasedSha256SumsName: string | null;
  readonly maxManifestBytes: number;
  readonly maxArchiveBytes: number;
  readonly maxReceiptBytes: number;
}): LoadedReleaseInput {
  const {
    inputPath,
    resolvedPath,
    hasExactSha256Sums,
    miscasedSha256SumsName,
    maxManifestBytes,
    maxArchiveBytes,
    maxReceiptBytes,
  } = params;

  // Step B1: Strict directory canonicalization & Windows path verification.
  let canonicalBundleDir: string;
  try {
    canonicalBundleDir = resolveStrictRealpath(resolvedPath);
  } catch (err: unknown) {
    throw new Error(
      `Failed to resolve canonical path for release bundle directory "${resolvedPath}": ${formatUnknownError(err)}`,
    );
  }
  assertSafeDiffWindowsPath(canonicalBundleDir, inputPath, 'release bundle directory');

  let canonicalDirStat: fs.Stats;
  try {
    canonicalDirStat = fs.lstatSync(canonicalBundleDir);
  } catch (err: unknown) {
    throw new Error(
      `Release bundle directory "${canonicalBundleDir}" cannot be inspected: ${formatUnknownError(err)}`,
    );
  }
  if (canonicalDirStat.isSymbolicLink() || !canonicalDirStat.isDirectory()) {
    throw new Error(
      `Release bundle directory "${canonicalBundleDir}" must be a regular non-symlink directory.`,
    );
  }

  if (miscasedSha256SumsName !== null) {
    throw new Error(
      `Release bundle directory "${canonicalBundleDir}" contains mis-cased "${miscasedSha256SumsName}" (expected exact "${SHA256SUMS_FILENAME}").`,
    );
  }

  // Step B2: Exact-case receipt.json pre-check & strict containment.
  const receiptPath = path.join(canonicalBundleDir, BUNDLE_RECEIPT_FILENAME);
  let receiptStat: fs.Stats;
  try {
    receiptStat = fs.lstatSync(receiptPath);
  } catch (err: unknown) {
    throw new Error(
      `Failed to inspect "${receiptPath}" inside release bundle directory: ${formatUnknownError(err)}`,
    );
  }
  if (receiptStat.isSymbolicLink() || !receiptStat.isFile()) {
    throw new Error(
      `"${receiptPath}" inside release bundle directory must be a regular file (symlinks are forbidden).`,
    );
  }

  let canonicalReceiptPath: string;
  try {
    canonicalReceiptPath = resolveStrictRealpath(receiptPath);
  } catch (err: unknown) {
    throw new Error(
      `Failed to resolve canonical path for "${receiptPath}": ${formatUnknownError(err)}`,
    );
  }
  if (
    !isStrictSubpath(canonicalBundleDir, canonicalReceiptPath) ||
    !pathsEqual(path.dirname(canonicalReceiptPath), canonicalBundleDir) ||
    path.basename(canonicalReceiptPath) !== BUNDLE_RECEIPT_FILENAME
  ) {
    throw new Error(
      `Receipt "${receiptPath}" escapes or mismatches exact filename inside release bundle directory "${canonicalBundleDir}".`,
    );
  }

  // Step B3: Single-pass offline bundle verification (verifyReleaseBundleWithManifest when SHA256SUMS is present;
  // relocated verifyReleaseReceiptWithManifest otherwise). Both read the archive via O_NOFOLLOW + dev/ino +
  // bounded fd reads and return the verified BuildManifest directly without a 2nd archive inflate/re-parse.
  let receiptReport: ReleaseReceiptVerifyReport;
  let verifiedArchiveManifest: VerifiedArchiveManifestInfo | null;
  if (hasExactSha256Sums) {
    const bundleRes = verifyReleaseBundleWithManifest({
      bundleDir: canonicalBundleDir,
      maxFileBytes: Math.max(DEFAULT_MAX_BUNDLE_FILE_BYTES, maxArchiveBytes, maxReceiptBytes),
      maxReceiptBytes,
      maxArchiveUncompressedBytes: maxArchiveBytes,
    });
    const bundleReport = bundleRes.report;
    if (
      !bundleReport.ok ||
      bundleReport.errors.length > 0 ||
      bundleReport.manifestVerification === null ||
      !bundleReport.manifestVerification.ok ||
      bundleReport.receiptVerification === null
    ) {
      const detail =
        bundleReport.errors.length > 0
          ? bundleReport.errors.join('; ')
          : 'verifyReleaseBundle reported ok=false.';
      throw new Error(
        `Release bundle "${canonicalBundleDir}" failed bundle verification (${bundleReport.errors.length} error(s)): ${detail}`,
      );
    }
    if (
      !pathsEqual(bundleReport.bundleDir, canonicalBundleDir) ||
      !pathsEqual(bundleReport.receiptPath, canonicalReceiptPath)
    ) {
      throw new Error(
        `Release bundle "${canonicalBundleDir}" verification returned mismatched canonical paths.`,
      );
    }
    receiptReport = bundleReport.receiptVerification;
    verifiedArchiveManifest = bundleRes.verifiedArchiveManifest;
    if (
      bundleReport.archiveSha256 !== receiptReport.archiveSha256 ||
      bundleReport.aggregateSha256 !== receiptReport.aggregateSha256
    ) {
      throw new Error(
        `Release bundle "${canonicalBundleDir}" bundle verification digests diverge from receipt verification.`,
      );
    }
  } else {
    const receiptRes = verifyReleaseReceiptWithManifest({
      receiptPath: canonicalReceiptPath,
      bundleDir: canonicalBundleDir,
      maxReceiptBytes,
      maxArchiveUncompressedBytes: maxArchiveBytes,
    });
    receiptReport = receiptRes.report;
    verifiedArchiveManifest = receiptRes.verifiedArchiveManifest;
  }

  if (!receiptReport.ok || receiptReport.errors.length > 0) {
    const detail =
      receiptReport.errors.length > 0
        ? receiptReport.errors.join('; ')
        : 'verifyReleaseReceipt reported ok=false.';
    throw new Error(
      `Release bundle "${canonicalBundleDir}" failed receipt verification (${receiptReport.errors.length} error(s)): ${detail}`,
    );
  }

  const verifiedArchivePath = receiptReport.archivePath;
  const verifiedSha256Path = receiptReport.sha256FilePath;
  const verifiedArchiveSha = receiptReport.archiveSha256;
  const verifiedAggregateSha = receiptReport.aggregateSha256;
  const verifiedPkgName = receiptReport.packageName;
  const verifiedPkgVer = receiptReport.packageVersion;
  const verifiedArchiveSummary = receiptReport.archiveVerify;

  if (
    receiptReport.resolutionMode !== 'relocated' ||
    receiptReport.bundleDir === null ||
    !pathsEqual(receiptReport.bundleDir, canonicalBundleDir) ||
    !pathsEqual(receiptReport.receiptPath, canonicalReceiptPath) ||
    verifiedArchivePath === null ||
    verifiedSha256Path === null ||
    verifiedArchiveSha === null ||
    verifiedAggregateSha === null ||
    verifiedPkgName === null ||
    verifiedPkgVer === null ||
    verifiedArchiveSummary === null ||
    !verifiedArchiveSummary.ok ||
    !verifiedArchiveSummary.budgetsOk ||
    verifiedArchiveSummary.archiveSha256 !== verifiedArchiveSha ||
    verifiedArchiveSummary.aggregateSha256 !== verifiedAggregateSha
  ) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" receipt verification returned incomplete or inconsistent provenance metadata.`,
    );
  }

  // Step B4: Strict containment & exact-case live root listing defense-in-depth (including concurrent SHA256SUMS changes).
  if (
    pathsEqual(verifiedArchivePath, verifiedSha256Path) ||
    !isStrictSubpath(canonicalBundleDir, verifiedArchivePath) ||
    !pathsEqual(path.dirname(verifiedArchivePath), canonicalBundleDir) ||
    !isStrictSubpath(canonicalBundleDir, verifiedSha256Path) ||
    !pathsEqual(path.dirname(verifiedSha256Path), canonicalBundleDir)
  ) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" resolved archive or checksum path outside bundle root.`,
    );
  }

  const archiveBasename = path.basename(verifiedArchivePath);
  const sha256Basename = path.basename(verifiedSha256Path);

  let liveRootEntries: string[];
  try {
    liveRootEntries = fs.readdirSync(canonicalBundleDir);
  } catch (err: unknown) {
    throw new Error(
      `Failed to re-read release bundle directory "${canonicalBundleDir}": ${formatUnknownError(err)}`,
    );
  }
  const liveRootClass = classifyReleaseDirRootEntries(liveRootEntries);
  if (liveRootClass.hasExactBuildManifest || liveRootClass.miscasedBuildManifestName !== null) {
    throw new Error(
      `Release directory "${canonicalBundleDir}" is ambiguous: contains both "${BUILD_MANIFEST_FILENAME}" and "${BUNDLE_RECEIPT_FILENAME}".`,
    );
  }
  if (liveRootClass.miscasedReceiptName !== null) {
    throw new Error(
      `Release bundle directory "${canonicalBundleDir}" contains mis-cased "${liveRootClass.miscasedReceiptName}" (expected exact "${BUNDLE_RECEIPT_FILENAME}").`,
    );
  }
  if (liveRootClass.miscasedSha256SumsName !== null) {
    throw new Error(
      `Release bundle directory "${canonicalBundleDir}" contains mis-cased "${liveRootClass.miscasedSha256SumsName}" (expected exact "${SHA256SUMS_FILENAME}").`,
    );
  }
  if (!hasExactSha256Sums && liveRootClass.hasExactSha256Sums) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" gained "${SHA256SUMS_FILENAME}" concurrently during verification; retry against a stable bundle directory.`,
    );
  }
  if (hasExactSha256Sums && !liveRootClass.hasExactSha256Sums) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" lost "${SHA256SUMS_FILENAME}" concurrently during verification.`,
    );
  }

  const liveRootSet = new Set<string>(liveRootEntries);
  if (
    !liveRootSet.has(BUNDLE_RECEIPT_FILENAME) ||
    !liveRootSet.has(archiveBasename) ||
    !liveRootSet.has(sha256Basename)
  ) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" is missing exact-case required files ("${BUNDLE_RECEIPT_FILENAME}", "${archiveBasename}", "${sha256Basename}").`,
    );
  }

  if (receiptReport.screenshots.checked) {
    const resolvedScreensDir = receiptReport.screenshots.resolvedDir;
    if (
      !receiptReport.screenshots.ok ||
      resolvedScreensDir === null ||
      !isStrictSubpath(canonicalBundleDir, resolvedScreensDir) ||
      !pathsEqual(path.dirname(resolvedScreensDir), canonicalBundleDir) ||
      !liveRootSet.has(BUNDLE_SCREENS_DIR_NAME)
    ) {
      throw new Error(
        `Release bundle "${canonicalBundleDir}" screenshots directory failed exact-case containment check (expected "${BUNDLE_SCREENS_DIR_NAME}").`,
      );
    }
  }

  // Step B6: Reuse the single-pass verified BuildManifest (already read via O_NOFOLLOW + dev/ino + SHA-256
  // verified & inflated once inside verifyAndReadReleaseArchive), enforcing maxManifestBytes & provenance parity.
  if (verifiedArchiveManifest === null) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" verification did not yield a verified "${BUILD_MANIFEST_FILENAME}".`,
    );
  }
  if (
    verifiedArchiveManifest.manifestRawBytes <= 0 ||
    verifiedArchiveManifest.manifestRawBytes > maxManifestBytes
  ) {
    throw new Error(
      `Archived "${BUILD_MANIFEST_FILENAME}" inside "${verifiedArchivePath}" size ${verifiedArchiveManifest.manifestRawBytes} B is outside allowed bounds (1..${maxManifestBytes} B).`,
    );
  }
  const manifestLabel = `${verifiedArchivePath}::${BUILD_MANIFEST_FILENAME}`;
  const manifest = validateBuildManifest(verifiedArchiveManifest.manifest, manifestLabel);
  const archivedFileCount = manifest.files.length + 1;

  if (manifest.aggregateSha256 !== verifiedAggregateSha) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" manifest aggregateSha256 mismatch vs receipt: receipt=${verifiedAggregateSha}, archive=${manifest.aggregateSha256}.`,
    );
  }
  if (manifest.packageName !== verifiedPkgName || manifest.packageVersion !== verifiedPkgVer) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" package identity mismatch vs receipt: receipt="${verifiedPkgName}@${verifiedPkgVer}", archive="${manifest.packageName}@${manifest.packageVersion}".`,
    );
  }
  if (archivedFileCount !== verifiedArchiveSummary.fileCount) {
    throw new Error(
      `Release bundle "${canonicalBundleDir}" archive file count mismatch vs receipt verification: verified=${verifiedArchiveSummary.fileCount}, extracted=${archivedFileCount}.`,
    );
  }

  return {
    inputPath,
    resolvedPath,
    inputKind: 'bundle-dir',
    manifest,
  };
}

export function loadManifestFromReleaseInput(
  inputPath: string,
  options?: LoadManifestOptions,
): LoadedReleaseInput {
  if (
    typeof inputPath !== 'string' ||
    inputPath.trim().length === 0 ||
    CONTROL_CHARS_RE.test(inputPath)
  ) {
    throw new Error('Release input path must be a non-empty valid path.');
  }
  const rawOptions: unknown = options;
  if (rawOptions !== undefined && !isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid load options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  assertSafeDiffWindowsPath(inputPath, inputPath, 'release input');

  const rawMaxManifestBytes: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'maxManifestBytes', 'load options.maxManifestBytes')
      : undefined;
  const rawMaxArchiveBytes: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'maxArchiveBytes', 'load options.maxArchiveBytes')
      : undefined;
  const rawMaxReceiptBytes: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'maxReceiptBytes', 'load options.maxReceiptBytes')
      : undefined;
  const maxManifestBytes =
    rawMaxManifestBytes !== undefined
      ? assertPositiveSafeInt(rawMaxManifestBytes, 'maxManifestBytes')
      : MAX_MANIFEST_FILE_BYTES;
  const maxArchiveBytes =
    rawMaxArchiveBytes !== undefined
      ? assertPositiveSafeInt(rawMaxArchiveBytes, 'maxArchiveBytes')
      : MAX_ARCHIVE_FILE_BYTES;
  const maxReceiptBytes =
    rawMaxReceiptBytes !== undefined
      ? assertPositiveSafeInt(rawMaxReceiptBytes, 'maxReceiptBytes')
      : MAX_RECEIPT_FILE_BYTES;

  const resolvedPath = path.resolve(inputPath);
  assertSafeDiffWindowsPath(resolvedPath, inputPath, 'release input');

  const ancestorCheck = findForbiddenSymlinkAncestor(resolvedPath);
  if (ancestorCheck.kind === 'symlink') {
    throw new Error(
      `Release input "${resolvedPath}" traverses forbidden symbolic link/junction ancestor "${ancestorCheck.ancestor}".`,
    );
  }
  if (ancestorCheck.kind === 'error') {
    throw new Error(
      `Failed to inspect ancestor "${ancestorCheck.ancestor}" of release input "${resolvedPath}": ${ancestorCheck.message}`,
    );
  }

  let stat: fs.BigIntStats;
  try {
    stat = fs.lstatSync(resolvedPath, { bigint: true });
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`Release input "${resolvedPath}" does not exist or cannot be inspected: ${msg}`);
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`Release input "${resolvedPath}" must not be a symbolic link.`);
  }

  if (stat.isDirectory()) {
    // Check root directory listing first for zero-ambiguity classification & exact casing (before reading payload files).
    let rootEntries: string[];
    try {
      rootEntries = fs.readdirSync(resolvedPath);
    } catch (err: unknown) {
      const msg = formatUnknownError(err);
      throw new Error(`Failed to read release directory "${resolvedPath}": ${msg}`);
    }
    const rootClass = classifyReleaseDirRootEntries(rootEntries);

    if (rootClass.miscasedBuildManifestName !== null) {
      throw new Error(
        `Release directory "${resolvedPath}" contains mis-cased "${rootClass.miscasedBuildManifestName}" (expected exact "${BUILD_MANIFEST_FILENAME}").`,
      );
    }
    if (
      rootClass.hasExactBuildManifest &&
      (rootClass.hasExactReceipt || rootClass.miscasedReceiptName !== null)
    ) {
      throw new Error(
        `Release directory "${resolvedPath}" is ambiguous: contains both "${BUILD_MANIFEST_FILENAME}" and "${rootClass.miscasedReceiptName ?? BUNDLE_RECEIPT_FILENAME}". Pass either a dist directory or a release handoff bundle directory.`,
      );
    }

    if (!rootClass.hasExactBuildManifest) {
      if (rootClass.miscasedReceiptName !== null) {
        throw new Error(
          `Release directory "${resolvedPath}" contains mis-cased "${rootClass.miscasedReceiptName}" (expected exact "${BUNDLE_RECEIPT_FILENAME}").`,
        );
      }
      if (!rootClass.hasExactReceipt) {
        throw new Error(
          `Release directory "${resolvedPath}" is missing required "${BUILD_MANIFEST_FILENAME}" (or "${BUNDLE_RECEIPT_FILENAME}" for a release handoff bundle directory).`,
        );
      }
      return loadManifestFromBundleDir({
        inputPath,
        resolvedPath,
        hasExactSha256Sums: rootClass.hasExactSha256Sums,
        miscasedSha256SumsName: rootClass.miscasedSha256SumsName,
        maxManifestBytes,
        maxArchiveBytes,
        maxReceiptBytes,
      });
    }

    const manifestPath = path.join(resolvedPath, BUILD_MANIFEST_FILENAME);
    let manifestStat: fs.BigIntStats;
    try {
      manifestStat = fs.lstatSync(manifestPath, { bigint: true });
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        throw new Error(
          `Release directory "${resolvedPath}" is missing required "${BUILD_MANIFEST_FILENAME}".`,
        );
      }
      const msg = formatUnknownError(err);
      throw new Error(`Failed to inspect "${manifestPath}": ${msg}`);
    }
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
      throw new Error(
        `"${manifestPath}" inside release directory must be a regular file (symlinks are forbidden).`,
      );
    }
    const manifestPreSize = Number(manifestStat.size);
    if (!Number.isSafeInteger(manifestPreSize) || manifestPreSize <= 0 || manifestPreSize > maxManifestBytes) {
      throw new Error(
        `Manifest file "${manifestPath}" size ${manifestStat.size.toString()} B is outside allowed bounds (1..${maxManifestBytes} B).`,
      );
    }

    // Validate build-manifest.json upfront before synchronously reading up to maxArchiveBytes of payloads.
    const manifestRead = readRegularFileSafeBounded({
      filePath: manifestPath,
      maxBytes: maxManifestBytes,
      minBytes: 1,
      label: `Manifest file "${manifestPath}"`,
      expectedStat: manifestStat,
    });
    if (!manifestRead.ok) {
      throw new Error(manifestRead.error);
    }
    const manifest = parseBuildManifestJson(
      decodeStrictUtf8(manifestRead.buffer, manifestPath),
      manifestPath,
    );

    const { hasExactManifestName, entries } = collectReleaseDirPayloads(resolvedPath, maxArchiveBytes);
    if (!hasExactManifestName) {
      throw new Error(
        `Release directory "${resolvedPath}" is missing required "${BUILD_MANIFEST_FILENAME}".`,
      );
    }

    verifyActualEntriesAgainstManifest(manifest, entries, resolvedPath);

    return {
      inputPath,
      resolvedPath,
      inputKind: 'dist-dir',
      manifest,
    };
  }

  if (!stat.isFile()) {
    throw new Error(`Release input "${resolvedPath}" must be a regular file or directory.`);
  }

  if (resolvedPath.toLowerCase().endsWith('.tar.gz')) {
    const archivePreSize = Number(stat.size);
    if (!Number.isSafeInteger(archivePreSize) || archivePreSize <= 0 || archivePreSize > maxArchiveBytes) {
      throw new Error(
        `Release archive "${resolvedPath}" size ${stat.size.toString()} B is outside allowed bounds (1..${maxArchiveBytes} B).`,
      );
    }
    const gzRead = readRegularFileSafeBounded({
      filePath: resolvedPath,
      maxBytes: maxArchiveBytes,
      minBytes: 1,
      label: `Release archive "${resolvedPath}"`,
      expectedStat: stat,
    });
    if (!gzRead.ok) {
      throw new Error(gzRead.error);
    }
    const gzBuffer = gzRead.buffer;
    const { manifest } = extractAndVerifyManifestFromTarGzBuffer(
      gzBuffer,
      resolvedPath,
      maxManifestBytes,
      maxArchiveBytes,
    );
    return {
      inputPath,
      resolvedPath,
      inputKind: 'tar-gz',
      manifest,
    };
  }

  const standalonePreSize = Number(stat.size);
  if (!Number.isSafeInteger(standalonePreSize) || standalonePreSize <= 0 || standalonePreSize > maxManifestBytes) {
    throw new Error(
      `Manifest file "${resolvedPath}" size ${stat.size.toString()} B is outside allowed bounds (1..${maxManifestBytes} B).`,
    );
  }
  const standaloneRead = readRegularFileSafeBounded({
    filePath: resolvedPath,
    maxBytes: maxManifestBytes,
    minBytes: 1,
    label: `Manifest file "${resolvedPath}"`,
    expectedStat: stat,
  });
  if (!standaloneRead.ok) {
    throw new Error(standaloneRead.error);
  }
  const manifest = parseBuildManifestJson(
    decodeStrictUtf8(standaloneRead.buffer, resolvedPath),
    resolvedPath,
  );
  return {
    inputPath,
    resolvedPath,
    inputKind: 'manifest-file',
    manifest,
  };
}

function classifyDiffStatus(
  hasBase: boolean,
  hasHead: boolean,
  deltaRawBytes: number,
  deltaGzipBytes: number,
): ChunkDiffStatus {
  if (!hasBase && hasHead) {
    return 'added';
  }
  if (hasBase && !hasHead) {
    return 'removed';
  }
  if (deltaRawBytes === 0 && deltaGzipBytes === 0) {
    return 'unchanged';
  }
  if (deltaRawBytes > 0 || deltaGzipBytes > 0) {
    return 'regressed';
  }
  return 'improved';
}

function buildByteMetricDiff(baseBytes: number, headBytes: number): ByteMetricDiff {
  const normBase = normalizeZero(baseBytes);
  const normHead = normalizeZero(headBytes);
  const deltaBytes = normalizeZero(normHead - normBase);
  return {
    baseBytes: normBase,
    headBytes: normHead,
    deltaBytes,
    baseDecimalKb: toDecimalKb(normBase),
    headDecimalKb: toDecimalKb(normHead),
    deltaDecimalKb: toDecimalKb(deltaBytes),
    deltaPct: computeDeltaPct(normBase, deltaBytes),
  };
}

function buildCountMetricDiff(base: number, head: number): CountMetricDiff {
  const normBase = normalizeZero(base);
  const normHead = normalizeZero(head);
  const delta = normalizeZero(normHead - normBase);
  return {
    base: normBase,
    head: normHead,
    delta,
    deltaPct: computeDeltaPct(normBase, delta),
  };
}

function buildTotalBudgetHeadroom(headBytes: number, limitBytes: number): TotalBudgetHeadroom {
  const normHead = normalizeZero(headBytes);
  const normLimit = normalizeZero(limitBytes);
  const headroomBytes = normalizeZero(normLimit - normHead);
  return {
    limitBytes: normLimit,
    limitDecimalKb: toDecimalKb(normLimit),
    headBytes: normHead,
    headDecimalKb: toDecimalKb(normHead),
    headroomBytes,
    headroomDecimalKb: toDecimalKb(headroomBytes),
    utilizationPct: computeUtilizationPct(normHead, normLimit),
    overBudget: normHead > normLimit,
  };
}

function groupManifestArtifacts(
  manifest: BuildManifest,
  knownChunkNames: readonly string[] | undefined,
): {
  readonly jsChunks: Map<string, AggregatedJsChunk>;
  readonly nonJsFiles: Map<string, AggregatedNonJsFile>;
  readonly filesJsRawBytes: number;
  readonly filesJsGzipBytes: number;
  readonly filesCssRawBytes: number;
  readonly filesCssGzipBytes: number;
} {
  const jsChunks = new Map<string, AggregatedJsChunk>();
  const nonJsFiles = new Map<string, AggregatedNonJsFile>();
  let filesJsRawBytes = 0;
  let filesJsGzipBytes = 0;
  let filesCssRawBytes = 0;
  let filesCssGzipBytes = 0;

  for (const file of manifest.files) {
    const normalizedPath = normalizeLeadingDotSlash(file.path);

    if (file.kind === 'js') {
      filesJsRawBytes += file.rawBytes;
      filesJsGzipBytes += file.gzipBytes;

      const extracted =
        knownChunkNames === undefined
          ? extractChunkNameFromPath(normalizedPath)
          : extractChunkNameFromPathWithSortedKnown(normalizedPath, knownChunkNames);
      const isExtracted = extracted !== null;
      const displayName = extracted ?? normalizedPath;
      const groupKey = isExtracted ? `chunk:${displayName}` : `file:${displayName}`;
      const existing = jsChunks.get(groupKey);
      if (existing === undefined) {
        jsChunks.set(groupKey, {
          displayName,
          rawBytes: file.rawBytes,
          gzipBytes: file.gzipBytes,
          paths: [normalizedPath],
          isExtracted,
        });
      } else {
        existing.rawBytes += file.rawBytes;
        existing.gzipBytes += file.gzipBytes;
        existing.paths.push(normalizedPath);
      }
      continue;
    }

    if (file.kind === 'css') {
      filesCssRawBytes += file.rawBytes;
      filesCssGzipBytes += file.gzipBytes;
    }

    const nonJsKind: NonJsArtifactKind = file.kind;
    const existingNonJs = nonJsFiles.get(normalizedPath);
    if (existingNonJs === undefined) {
      nonJsFiles.set(normalizedPath, {
        kind: nonJsKind,
        rawBytes: file.rawBytes,
        gzipBytes: file.gzipBytes,
      });
    } else {
      existingNonJs.kind = nonJsKind;
      existingNonJs.rawBytes += file.rawBytes;
      existingNonJs.gzipBytes += file.gzipBytes;
    }
  }

  for (const chunk of jsChunks.values()) {
    chunk.paths.sort(compareAscii);
  }

  return {
    jsChunks,
    nonJsFiles,
    filesJsRawBytes,
    filesJsGzipBytes,
    filesCssRawBytes,
    filesCssGzipBytes,
  };
}

function validateThresholds(thresholds: ReleaseDiffThresholds | undefined): {
  readonly failOnBudget: boolean;
  readonly maxJsRawDeltaKb: number | null;
  readonly maxJsGzipDeltaKb: number | null;
} {
  const rawThresholdsObj = thresholds as Readonly<Record<string, unknown>> | undefined;
  const rawFailOnBudget: unknown =
    rawThresholdsObj !== undefined
      ? safeReadProp(rawThresholdsObj, 'failOnBudget', 'diff thresholds.failOnBudget')
      : undefined;
  const rawMaxInput: unknown =
    rawThresholdsObj !== undefined
      ? safeReadProp(rawThresholdsObj, 'maxJsRawDeltaKb', 'diff thresholds.maxJsRawDeltaKb')
      : undefined;
  const rawMax: unknown = rawMaxInput !== undefined ? rawMaxInput : null;
  const rawGzipInput: unknown =
    rawThresholdsObj !== undefined
      ? safeReadProp(rawThresholdsObj, 'maxJsGzipDeltaKb', 'diff thresholds.maxJsGzipDeltaKb')
      : undefined;
  const gzipMax: unknown = rawGzipInput !== undefined ? rawGzipInput : null;

  if (rawFailOnBudget !== undefined && typeof rawFailOnBudget !== 'boolean') {
    throw new Error(
      `Invalid failOnBudget "${formatUntrustedValue(rawFailOnBudget)}" (expected boolean).`,
    );
  }
  const failOnBudget = rawFailOnBudget === true;

  if (rawMax !== null && (typeof rawMax !== 'number' || !Number.isFinite(rawMax) || rawMax < 0)) {
    throw new Error(
      `Invalid maxJsRawDeltaKb "${formatUntrustedValue(rawMax)}" (expected finite number >= 0).`,
    );
  }
  if (gzipMax !== null && (typeof gzipMax !== 'number' || !Number.isFinite(gzipMax) || gzipMax < 0)) {
    throw new Error(
      `Invalid maxJsGzipDeltaKb "${formatUntrustedValue(gzipMax)}" (expected finite number >= 0).`,
    );
  }

  return {
    failOnBudget,
    maxJsRawDeltaKb: rawMax === null ? null : normalizeZero(rawMax),
    maxJsGzipDeltaKb: gzipMax === null ? null : normalizeZero(gzipMax),
  };
}

function buildMetadataSummary(
  manifest: BuildManifest,
  meta?: { readonly inputPath: string; readonly inputKind: ReleaseInputKind },
): ManifestMetadataSummary {
  return {
    inputPath: meta?.inputPath ?? null,
    inputKind: meta?.inputKind ?? null,
    packageName: manifest.packageName,
    packageVersion: manifest.packageVersion,
    base: manifest.base,
    viteVersion: manifest.viteVersion,
    phaserVersion: manifest.phaserVersion,
    aggregateSha256: manifest.aggregateSha256,
  };
}

export function diffReleaseManifests(
  baseManifestInput: BuildManifest,
  headManifestInput: BuildManifest,
  options?: DiffManifestOptions,
): ReleaseDiffReport {
  const rawOptions: unknown = options;
  if (rawOptions !== undefined && !isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid diff options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const rawBudgets: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'budgets', 'diff options.budgets')
      : undefined;
  if (rawBudgets !== undefined && !isPlainObject(rawBudgets)) {
    throw new Error(
      `Invalid budgets option "${formatUntrustedValue(rawBudgets)}" (expected ReleaseBudgetConfig object).`,
    );
  }
  const rawThresholds: unknown =
    rawOptions !== undefined
      ? safeReadProp(rawOptions, 'thresholds', 'diff options.thresholds')
      : undefined;
  if (rawThresholds !== undefined && !isPlainObject(rawThresholds)) {
    throw new Error(
      `Invalid thresholds option "${formatUntrustedValue(rawThresholds)}" (expected plain object).`,
    );
  }
  const validateMetaOption = (
    rawMeta: unknown,
    label: 'baseMeta' | 'headMeta',
  ): { readonly inputPath: string; readonly inputKind: ReleaseInputKind } | undefined => {
    if (rawMeta === undefined) {
      return undefined;
    }
    if (!isPlainObject(rawMeta)) {
      throw new Error(
        `Invalid ${label} option "${formatUntrustedValue(rawMeta)}" (expected plain object).`,
      );
    }
    const metaPath = safeReadProp(rawMeta, 'inputPath', `diff options.${label}.inputPath`);
    const metaKind = safeReadProp(rawMeta, 'inputKind', `diff options.${label}.inputKind`);
    if (typeof metaPath !== 'string' || metaPath.trim().length === 0 || CONTROL_CHARS_RE.test(metaPath)) {
      throw new Error(
        `Invalid ${label}.inputPath "${formatUntrustedValue(metaPath)}" (expected non-empty string without control characters).`,
      );
    }
    if (
      metaKind !== 'manifest-file' &&
      metaKind !== 'dist-dir' &&
      metaKind !== 'tar-gz' &&
      metaKind !== 'bundle-dir'
    ) {
      throw new Error(
        `Invalid ${label}.inputKind "${formatUntrustedValue(metaKind)}" (expected "manifest-file", "dist-dir", "tar-gz", or "bundle-dir").`,
      );
    }
    return { inputPath: metaPath, inputKind: metaKind };
  };
  const validatedBaseMeta =
    rawOptions !== undefined
      ? validateMetaOption(
          safeReadProp(rawOptions, 'baseMeta', 'diff options.baseMeta'),
          'baseMeta',
        )
      : undefined;
  const validatedHeadMeta =
    rawOptions !== undefined
      ? validateMetaOption(
          safeReadProp(rawOptions, 'headMeta', 'diff options.headMeta'),
          'headMeta',
        )
      : undefined;
  const baseManifest = validateBuildManifest(baseManifestInput, 'base manifest');
  const headManifest = validateBuildManifest(headManifestInput, 'head manifest');
  const budgets: ReleaseBudgetConfig = snapshotAndValidateReleaseBudgetConfig(
    rawBudgets !== undefined ? rawBudgets : DEFAULT_RELEASE_BUDGETS,
  );
  const normalizedThresholds = validateThresholds(
    rawThresholds !== undefined ? (rawThresholds as unknown as ReleaseDiffThresholds) : undefined,
  );

  const headBudgets = evaluateBuildBudgets(headManifest, budgets);

  const knownChunkNames =
    budgets === DEFAULT_RELEASE_BUDGETS
      ? undefined
      : Array.from(new Set<string>([...budgets.requiredChunks, ...Object.keys(budgets.chunkBudgets)]))
          .filter((name) => name.length > 0)
          .sort((a, b) => b.length - a.length || compareAscii(a, b));

  const unknownChunkBudget: ChunkSizeBudget = {
    maxRawBytes: budgets.maxUnknownJsChunkRawBytes,
    maxGzipBytes: budgets.maxUnknownJsChunkGzipBytes,
  };

  const baseGrouped = groupManifestArtifacts(baseManifest, knownChunkNames);
  const headGrouped = groupManifestArtifacts(headManifest, knownChunkNames);

  const allGroupKeys = Array.from(
    new Set<string>([...baseGrouped.jsChunks.keys(), ...headGrouped.jsChunks.keys()]),
  ).sort((keyA, keyB) => {
    const entryA = headGrouped.jsChunks.get(keyA) ?? baseGrouped.jsChunks.get(keyA);
    const entryB = headGrouped.jsChunks.get(keyB) ?? baseGrouped.jsChunks.get(keyB);
    const nameA = entryA?.displayName ?? keyA;
    const nameB = entryB?.displayName ?? keyB;
    const cmp = compareAscii(nameA, nameB);
    if (cmp !== 0) {
      return cmp;
    }
    const extA = entryA?.isExtracted ?? false;
    const extB = entryB?.isExtracted ?? false;
    if (extA !== extB) {
      return extA ? -1 : 1;
    }
    return compareAscii(keyA, keyB);
  });

  const chunkDiffs: ChunkSizeDiff[] = [];
  let addedChunks = 0;
  let removedChunks = 0;
  let regressedChunks = 0;
  let improvedChunks = 0;
  let unchangedChunks = 0;
  let overBudgetChunks = 0;

  for (const groupKey of allGroupKeys) {
    const baseEntry = baseGrouped.jsChunks.get(groupKey);
    const headEntry = headGrouped.jsChunks.get(groupKey);
    const chunkName = headEntry?.displayName ?? baseEntry?.displayName ?? groupKey;
    const baseRawBytes = baseEntry?.rawBytes ?? 0;
    const headRawBytes = headEntry?.rawBytes ?? 0;
    const deltaRawBytes = headRawBytes - baseRawBytes;
    const baseGzipBytes = baseEntry?.gzipBytes ?? 0;
    const headGzipBytes = headEntry?.gzipBytes ?? 0;
    const deltaGzipBytes = headGzipBytes - baseGzipBytes;

    const status = classifyDiffStatus(
      baseEntry !== undefined,
      headEntry !== undefined,
      deltaRawBytes,
      deltaGzipBytes,
    );

    if (status === 'added') {
      addedChunks += 1;
    } else if (status === 'removed') {
      removedChunks += 1;
    } else if (status === 'regressed') {
      regressedChunks += 1;
    } else if (status === 'improved') {
      improvedChunks += 1;
    } else {
      unchangedChunks += 1;
    }

    const isExtracted = headEntry !== undefined ? headEntry.isExtracted : (baseEntry?.isExtracted ?? false);
    const isKnownBudget = isExtracted && hasOwn(budgets.chunkBudgets, chunkName);
    const chunkBudget: ChunkSizeBudget = isKnownBudget
      ? (budgets.chunkBudgets[chunkName] as ChunkSizeBudget)
      : unknownChunkBudget;

    const rawBudgetBytes = normalizeZero(chunkBudget.maxRawBytes);
    const gzipBudgetBytes = normalizeZero(chunkBudget.maxGzipBytes);
    const rawHeadroomBytes = normalizeZero(rawBudgetBytes - headRawBytes);
    const gzipHeadroomBytes = normalizeZero(gzipBudgetBytes - headGzipBytes);
    const overBudget = headRawBytes > rawBudgetBytes || headGzipBytes > gzipBudgetBytes;

    if (overBudget) {
      overBudgetChunks += 1;
    }

    chunkDiffs.push({
      chunkName,
      status,
      basePaths: baseEntry !== undefined ? [...baseEntry.paths] : [],
      headPaths: headEntry !== undefined ? [...headEntry.paths] : [],
      baseRawBytes,
      headRawBytes,
      deltaRawBytes,
      deltaRawDecimalKb: toDecimalKb(deltaRawBytes),
      deltaRawPct: computeDeltaPct(baseRawBytes, deltaRawBytes),
      baseGzipBytes,
      headGzipBytes,
      deltaGzipBytes,
      deltaGzipDecimalKb: toDecimalKb(deltaGzipBytes),
      deltaGzipPct: computeDeltaPct(baseGzipBytes, deltaGzipBytes),
      rawBudgetBytes,
      gzipBudgetBytes,
      rawHeadroomBytes,
      gzipHeadroomBytes,
      rawHeadroomDecimalKb: toDecimalKb(rawHeadroomBytes),
      gzipHeadroomDecimalKb: toDecimalKb(gzipHeadroomBytes),
      isKnownBudget,
      overBudget,
    });
  }

  const allNonJsPaths = Array.from(
    new Set<string>([...baseGrouped.nonJsFiles.keys(), ...headGrouped.nonJsFiles.keys()]),
  ).sort(compareAscii);

  const nonJsFileDiffs: NonJsFileDiff[] = [];
  for (const filePath of allNonJsPaths) {
    const baseEntry = baseGrouped.nonJsFiles.get(filePath);
    const headEntry = headGrouped.nonJsFiles.get(filePath);
    const baseRawBytes = baseEntry?.rawBytes ?? 0;
    const headRawBytes = headEntry?.rawBytes ?? 0;
    const deltaRawBytes = headRawBytes - baseRawBytes;
    const baseGzipBytes = baseEntry?.gzipBytes ?? 0;
    const headGzipBytes = headEntry?.gzipBytes ?? 0;
    const deltaGzipBytes = headGzipBytes - baseGzipBytes;
    const kind: NonJsArtifactKind = headEntry?.kind ?? baseEntry?.kind ?? 'other';

    nonJsFileDiffs.push({
      path: filePath,
      kind,
      status: classifyDiffStatus(
        baseEntry !== undefined,
        headEntry !== undefined,
        deltaRawBytes,
        deltaGzipBytes,
      ),
      baseRawBytes,
      headRawBytes,
      deltaRawBytes,
      deltaRawDecimalKb: toDecimalKb(deltaRawBytes),
      deltaRawPct: computeDeltaPct(baseRawBytes, deltaRawBytes),
      baseGzipBytes,
      headGzipBytes,
      deltaGzipBytes,
      deltaGzipDecimalKb: toDecimalKb(deltaGzipBytes),
      deltaGzipPct: computeDeltaPct(baseGzipBytes, deltaGzipBytes),
    });
  }

  const effectiveHeadJsRawBytes = Math.max(headManifest.totals.jsRawBytes, headGrouped.filesJsRawBytes);
  const effectiveHeadJsGzipBytes = Math.max(headManifest.totals.jsGzipBytes, headGrouped.filesJsGzipBytes);
  const effectiveHeadCssRawBytes = Math.max(headManifest.totals.cssRawBytes, headGrouped.filesCssRawBytes);
  const effectiveHeadCssGzipBytes = Math.max(headManifest.totals.cssGzipBytes, headGrouped.filesCssGzipBytes);

  const totalsDiff: TotalsDiff = {
    fileCount: buildCountMetricDiff(baseManifest.totals.fileCount, headManifest.totals.fileCount),
    rawBytes: buildByteMetricDiff(baseManifest.totals.rawBytes, headManifest.totals.rawBytes),
    gzipBytes: buildByteMetricDiff(baseManifest.totals.gzipBytes, headManifest.totals.gzipBytes),
    jsRawBytes: buildByteMetricDiff(baseManifest.totals.jsRawBytes, headManifest.totals.jsRawBytes),
    jsGzipBytes: buildByteMetricDiff(baseManifest.totals.jsGzipBytes, headManifest.totals.jsGzipBytes),
    cssRawBytes: buildByteMetricDiff(baseManifest.totals.cssRawBytes, headManifest.totals.cssRawBytes),
    cssGzipBytes: buildByteMetricDiff(baseManifest.totals.cssGzipBytes, headManifest.totals.cssGzipBytes),
    htmlRawBytes: buildByteMetricDiff(baseManifest.totals.htmlRawBytes, headManifest.totals.htmlRawBytes),
    htmlGzipBytes: buildByteMetricDiff(baseManifest.totals.htmlGzipBytes, headManifest.totals.htmlGzipBytes),
    budgets: {
      jsRaw: buildTotalBudgetHeadroom(effectiveHeadJsRawBytes, budgets.maxTotalJsRawBytes),
      jsGzip: buildTotalBudgetHeadroom(effectiveHeadJsGzipBytes, budgets.maxTotalJsGzipBytes),
      cssRaw: buildTotalBudgetHeadroom(effectiveHeadCssRawBytes, budgets.maxTotalCssRawBytes),
      cssGzip: buildTotalBudgetHeadroom(effectiveHeadCssGzipBytes, budgets.maxTotalCssGzipBytes),
    },
  };

  const gateChecks: ThresholdGateCheck[] = [];
  const gateFailures: string[] = [];

  if (normalizedThresholds.failOnBudget) {
    const violationCount = headBudgets.violations.length;
    const message = headBudgets.ok
      ? `Head build passed all release size budgets (${headBudgets.evaluatedChunkCount} JS chunks evaluated).`
      : `Head build failed release size budgets (${violationCount} violation(s)): ${headBudgets.violations.map((v) => v.message).join('; ')}`;
    gateChecks.push({
      id: 'head-budget',
      ok: headBudgets.ok,
      actual: violationCount,
      limit: 0,
      unit: 'violations',
      message,
    });
    if (!headBudgets.ok) {
      gateFailures.push(message);
    }
  }

  if (normalizedThresholds.maxJsRawDeltaKb !== null) {
    const limitKb = normalizedThresholds.maxJsRawDeltaKb;
    const deltaBytes = totalsDiff.jsRawBytes.deltaBytes;
    const actualExactKb = normalizeZero(deltaBytes / 1000);
    const passed = actualExactKb <= limitKb;
    const signedBytes = formatSignedBytes(deltaBytes);
    const message = passed
      ? `Total JS raw delta ${signedBytes} (${formatSignedExactKb(actualExactKb)}) is within --max-js-raw-delta-kb ceiling (${limitKb} kB).`
      : `Total JS raw delta ${signedBytes} (${formatSignedExactKb(actualExactKb)}) exceeds --max-js-raw-delta-kb ceiling (${limitKb} kB).`;
    gateChecks.push({
      id: 'max-js-raw-delta-kb',
      ok: passed,
      actual: actualExactKb,
      limit: limitKb,
      unit: 'kB',
      message,
    });
    if (!passed) {
      gateFailures.push(message);
    }
  }

  if (normalizedThresholds.maxJsGzipDeltaKb !== null) {
    const limitKb = normalizedThresholds.maxJsGzipDeltaKb;
    const deltaBytes = totalsDiff.jsGzipBytes.deltaBytes;
    const actualExactKb = normalizeZero(deltaBytes / 1000);
    const passed = actualExactKb <= limitKb;
    const signedBytes = formatSignedBytes(deltaBytes);
    const message = passed
      ? `Total JS gzip9 delta ${signedBytes} (${formatSignedExactKb(actualExactKb)}) is within --max-js-gzip-delta-kb ceiling (${limitKb} kB).`
      : `Total JS gzip9 delta ${signedBytes} (${formatSignedExactKb(actualExactKb)}) exceeds --max-js-gzip-delta-kb ceiling (${limitKb} kB).`;
    gateChecks.push({
      id: 'max-js-gzip-delta-kb',
      ok: passed,
      actual: actualExactKb,
      limit: limitKb,
      unit: 'kB',
      message,
    });
    if (!passed) {
      gateFailures.push(message);
    }
  }

  const gates: ReleaseDiffGates = {
    ok: gateFailures.length === 0,
    checks: gateChecks,
    failures: gateFailures,
  };

  return {
    ok: gates.ok,
    base: buildMetadataSummary(baseManifest, validatedBaseMeta),
    head: buildMetadataSummary(headManifest, validatedHeadMeta),
    summary: {
      addedChunks,
      removedChunks,
      regressedChunks,
      improvedChunks,
      unchangedChunks,
      overBudgetChunks,
    },
    totalsDiff,
    chunkDiffs,
    nonJsFileDiffs,
    headBudgets,
    gates,
  };
}

function parseNonNegativeFiniteNumberArg(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
    throw new Error(`Invalid ${flag}="${raw}" (expected finite number >= 0).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid ${flag}="${raw}" (expected finite number >= 0).`);
  }
  return normalizeZero(parsed);
}

function validateCliPathValue(
  raw: string,
  label: string,
  rejectLeadingDash: boolean = false,
): string {
  if (
    raw.trim().length === 0 ||
    (rejectLeadingDash && raw.trimStart().startsWith('-')) ||
    CONTROL_CHARS_RE.test(raw)
  ) {
    throw new Error(`${label} requires a non-empty valid path.`);
  }
  assertSafeDiffWindowsPath(raw, raw, label);
  const resolved = path.resolve(process.cwd(), raw);
  assertSafeDiffWindowsPath(resolved, raw, label);
  return resolved;
}

function resolveSafeDiffRepoRoot(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawRepoRoot)
  ) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertSafeDiffWindowsPath(rawRepoRoot, rawRepoRoot, 'repoRoot');
  const resolved = path.resolve(rawRepoRoot);
  assertSafeDiffWindowsPath(resolved, rawRepoRoot, 'repoRoot');
  if (pathsEqual(path.parse(resolved).root, resolved)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

function parseDiffFormatArg(raw: string): DiffOutputFormat {
  if (raw === 'human' || raw === 'json' || raw === 'markdown') {
    return raw;
  }
  throw new Error(
    `Invalid --format "${formatUntrustedValue(raw)}" (expected "human", "json", or "markdown").`,
  );
}

const VALUE_TAKING_DIFF_FLAGS: ReadonlySet<string> = new Set([
  '--base',
  '--head',
  '--max-js-raw-delta-kb',
  '--max-js-gzip-delta-kb',
]);

export function wantsJsonOutputFromRawArgs(rawArgs: readonly string[]): boolean {
  if (!isSafeArray(rawArgs)) {
    return false;
  }
  try {
    const len = rawArgs.length;
    if (
      typeof len !== 'number' ||
      !Number.isSafeInteger(len) ||
      len < 0 ||
      len > MAX_SAFE_CLI_ARGV_LENGTH
    ) {
      return false;
    }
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
      if (VALUE_TAKING_DIFF_FLAGS.has(arg)) {
        i += 1;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function parseDiffCliArgs(
  argv: readonly string[],
  repoRoot: string = REPO_ROOT,
): DiffCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedRepoRoot = resolveSafeDiffRepoRoot(repoRoot);
  let basePath: string | null = null;
  let headPath: string | null = null;
  let failOnBudget = false;
  let maxJsRawDeltaKb: number | null = null;
  let maxJsGzipDeltaKb: number | null = null;
  let sawJson = false;
  let parsedFormat: DiffOutputFormat | null = null;
  let help = false;
  const positionals: string[] = [];

  const consumePathFlag = (
    flag: string,
    idx: number,
  ): { readonly resolved: string; readonly nextIdx: number } => {
    const next = validatedArgv[idx + 1];
    if (
      next === undefined ||
      next.trim().length === 0 ||
      next.trimStart().startsWith('-') ||
      CONTROL_CHARS_RE.test(next)
    ) {
      throw new Error(`Option ${flag} requires a non-empty path.`);
    }
    assertSafeDiffWindowsPath(next, next, flag);
    const resolved = path.resolve(process.cwd(), next);
    assertSafeDiffWindowsPath(resolved, next, flag);
    return {
      resolved,
      nextIdx: idx + 1,
    };
  };

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--json') {
      sawJson = true;
    } else if (arg === '--format') {
      if (parsedFormat !== null) {
        throw new Error('Duplicate --format option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined) {
        throw new Error('Option --format requires a value ("human", "json", or "markdown").');
      }
      parsedFormat = parseDiffFormatArg(next);
      i += 1;
    } else if (arg.startsWith('--format=')) {
      if (parsedFormat !== null) {
        throw new Error('Duplicate --format option.');
      }
      parsedFormat = parseDiffFormatArg(arg.slice('--format='.length));
    } else if (arg === '--fail-on-budget') {
      failOnBudget = true;
    } else if (arg === '--base') {
      if (basePath !== null) {
        throw new Error('Duplicate --base option.');
      }
      const { resolved, nextIdx } = consumePathFlag('--base', i);
      basePath = resolved;
      i = nextIdx;
    } else if (arg.startsWith('--base=')) {
      if (basePath !== null) {
        throw new Error('Duplicate --base option.');
      }
      basePath = validateCliPathValue(arg.slice('--base='.length), 'Option --base', true);
    } else if (arg === '--head') {
      if (headPath !== null) {
        throw new Error('Duplicate --head option.');
      }
      const { resolved, nextIdx } = consumePathFlag('--head', i);
      headPath = resolved;
      i = nextIdx;
    } else if (arg.startsWith('--head=')) {
      if (headPath !== null) {
        throw new Error('Duplicate --head option.');
      }
      headPath = validateCliPathValue(arg.slice('--head='.length), 'Option --head', true);
    } else if (arg === '--max-js-raw-delta-kb') {
      if (maxJsRawDeltaKb !== null) {
        throw new Error('Duplicate --max-js-raw-delta-kb option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined) {
        throw new Error('Option --max-js-raw-delta-kb requires a finite number >= 0.');
      }
      maxJsRawDeltaKb = parseNonNegativeFiniteNumberArg(next, '--max-js-raw-delta-kb');
      i += 1;
    } else if (arg.startsWith('--max-js-raw-delta-kb=')) {
      if (maxJsRawDeltaKb !== null) {
        throw new Error('Duplicate --max-js-raw-delta-kb option.');
      }
      maxJsRawDeltaKb = parseNonNegativeFiniteNumberArg(
        arg.slice('--max-js-raw-delta-kb='.length),
        '--max-js-raw-delta-kb',
      );
    } else if (arg === '--max-js-gzip-delta-kb') {
      if (maxJsGzipDeltaKb !== null) {
        throw new Error('Duplicate --max-js-gzip-delta-kb option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined) {
        throw new Error('Option --max-js-gzip-delta-kb requires a finite number >= 0.');
      }
      maxJsGzipDeltaKb = parseNonNegativeFiniteNumberArg(next, '--max-js-gzip-delta-kb');
      i += 1;
    } else if (arg.startsWith('--max-js-gzip-delta-kb=')) {
      if (maxJsGzipDeltaKb !== null) {
        throw new Error('Duplicate --max-js-gzip-delta-kb option.');
      }
      maxJsGzipDeltaKb = parseNonNegativeFiniteNumberArg(
        arg.slice('--max-js-gzip-delta-kb='.length),
        '--max-js-gzip-delta-kb',
      );
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      if (arg.trim().length === 0 || CONTROL_CHARS_RE.test(arg)) {
        throw new Error('Positional path argument must be a non-empty valid path.');
      }
      positionals.push(arg);
    }
  }

  if (sawJson && parsedFormat !== null) {
    throw new Error('Options --json and --format are mutually exclusive.');
  }
  const effectiveFormat: DiffOutputFormat = parsedFormat ?? (sawJson ? 'json' : 'human');

  if (positionals.length > 2) {
    throw new Error(`Unexpected positional argument: ${positionals[2] ?? ''}`);
  }
  if (positionals.length >= 1) {
    if (basePath !== null) {
      throw new Error(
        `Cannot specify both --base and positional argument "${positionals[0] ?? ''}". Use --head <path> instead.`,
      );
    }
    basePath = validateCliPathValue(positionals[0] ?? '', 'Base positional argument');
  }
  if (positionals.length === 2) {
    if (headPath !== null) {
      throw new Error(
        `Cannot specify both --head and second positional argument "${positionals[1] ?? ''}".`,
      );
    }
    headPath = validateCliPathValue(positionals[1] ?? '', 'Head positional argument');
  }

  if (!help && basePath === null) {
    throw new Error('Missing required base release input (--base <path> or first positional argument).');
  }

  return {
    basePath,
    headPath: headPath ?? path.join(resolvedRepoRoot, 'dist'),
    failOnBudget,
    maxJsRawDeltaKb,
    maxJsGzipDeltaKb,
    format: effectiveFormat,
    json: effectiveFormat === 'json',
    help,
  };
}

function tryLoadPreVerifiedHeadArchive(
  resolvedHeadPath: string,
  rawHint: unknown,
  maxManifestBytes: number,
  maxArchiveBytes: number,
): LoadedReleaseInput | null {
  if (!isPlainObject(rawHint) || !resolvedHeadPath.toLowerCase().endsWith('.tar.gz')) {
    return null;
  }
  let hintSha: unknown;
  let hintManifest: unknown;
  try {
    hintSha = safeReadProp(rawHint, 'archiveSha256', 'preVerifiedHeadArchive.archiveSha256');
    hintManifest = safeReadProp(
      rawHint,
      'verifiedManifest',
      'preVerifiedHeadArchive.verifiedManifest',
    );
  } catch {
    return null;
  }
  if (typeof hintSha !== 'string' || !SHA256_HEX_RE.test(hintSha)) {
    return null;
  }
  const bound = lookupVerifiedArchiveBinding(
    { verifiedManifest: hintManifest },
    hintSha,
    maxArchiveBytes,
  );
  if (bound === null || bound.frozenManifest.manifestRawBytes > maxManifestBytes) {
    return null;
  }
  const ancestorCheck = findForbiddenSymlinkAncestor(resolvedHeadPath);
  if (ancestorCheck.kind !== 'ok') {
    return null;
  }
  let lstat: fs.BigIntStats;
  let canonicalPath: string;
  try {
    lstat = fs.lstatSync(resolvedHeadPath, { bigint: true });
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return null;
    }
    canonicalPath = resolveStrictRealpath(resolvedHeadPath);
  } catch {
    return null;
  }
  if (path.basename(canonicalPath) !== path.basename(resolvedHeadPath)) {
    return null;
  }
  const openFlags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);
  let fd: number | null = null;
  try {
    fd = fs.openSync(canonicalPath, openFlags);
    const fstat = fs.fstatSync(fd, { bigint: true });
    if (
      !fstat.isFile() ||
      fstat.dev !== lstat.dev ||
      fstat.ino !== lstat.ino ||
      Number(fstat.size) !== bound.archiveBytes
    ) {
      return null;
    }
    const hash = crypto.createHash('sha256');
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, bound.archiveBytes + 1));
    let totalRead = 0;
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.byteLength, null);
      if (n === 0) {
        break;
      }
      totalRead += n;
      if (totalRead > bound.archiveBytes) {
        return null;
      }
      hash.update(chunk.subarray(0, n));
    }
    if (totalRead !== bound.archiveBytes || hash.digest('hex') !== bound.archiveSha256) {
      return null;
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort close.
      }
    }
  }
  return {
    inputPath: resolvedHeadPath,
    resolvedPath: canonicalPath,
    inputKind: 'tar-gz',
    manifest: bound.frozenManifest.manifest,
  };
}

export function runReleaseDiff(
  options: RunReleaseDiffOptions | DiffCliOptions,
  repoRoot: string = REPO_ROOT,
): ReleaseDiffReport {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error('Release diff options must be a plain object.');
  }

  const resolvedRepoRoot = resolveSafeDiffRepoRoot(repoRoot);

  const rawBasePath: unknown = safeReadProp(rawOptions, 'basePath', 'release diff options.basePath');
  if (
    rawBasePath === null ||
    rawBasePath === undefined ||
    (typeof rawBasePath === 'string' && rawBasePath.trim().length === 0)
  ) {
    throw new Error('Missing required base release input (--base <path>).');
  }
  if (typeof rawBasePath !== 'string' || CONTROL_CHARS_RE.test(rawBasePath)) {
    throw new Error(
      `Invalid basePath "${formatUntrustedValue(rawBasePath)}" (expected non-empty path without NUL or ASCII control characters).`,
    );
  }
  assertSafeDiffWindowsPath(rawBasePath, rawBasePath, 'basePath');
  const resolvedBasePath = path.resolve(resolvedRepoRoot, rawBasePath);
  assertSafeDiffWindowsPath(resolvedBasePath, rawBasePath, 'basePath');

  let resolvedHeadPath: string;
  const rawHeadPath: unknown = safeReadProp(rawOptions, 'headPath', 'release diff options.headPath');
  if (rawHeadPath === undefined) {
    resolvedHeadPath = path.join(resolvedRepoRoot, 'dist');
  } else {
    if (
      typeof rawHeadPath !== 'string' ||
      rawHeadPath.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawHeadPath)
    ) {
      throw new Error(
        `Invalid headPath "${formatUntrustedValue(rawHeadPath)}" (expected non-empty path without NUL or ASCII control characters).`,
      );
    }
    assertSafeDiffWindowsPath(rawHeadPath, rawHeadPath, 'headPath');
    resolvedHeadPath = path.resolve(resolvedRepoRoot, rawHeadPath);
    assertSafeDiffWindowsPath(resolvedHeadPath, rawHeadPath, 'headPath');
  }

  const maxManifestBytes = safeReadProp(
    rawOptions,
    'maxManifestBytes',
    'release diff options.maxManifestBytes',
  ) as number | undefined;
  const maxArchiveBytes = safeReadProp(
    rawOptions,
    'maxArchiveBytes',
    'release diff options.maxArchiveBytes',
  ) as number | undefined;
  const maxReceiptBytes = safeReadProp(
    rawOptions,
    'maxReceiptBytes',
    'release diff options.maxReceiptBytes',
  ) as number | undefined;
  let budgets: ReleaseBudgetConfig = DEFAULT_RELEASE_BUDGETS;
  const rawBudgets: unknown = safeReadProp(rawOptions, 'budgets', 'release diff options.budgets');
  if (rawBudgets !== undefined) {
    if (!isPlainObject(rawBudgets)) {
      throw new Error(
        `Invalid budgets option "${formatUntrustedValue(rawBudgets)}" (expected ReleaseBudgetConfig object).`,
      );
    }
    budgets = rawBudgets as unknown as ReleaseBudgetConfig;
  }
  const loadOpts: LoadManifestOptions = {
    ...(maxManifestBytes !== undefined ? { maxManifestBytes } : {}),
    ...(maxArchiveBytes !== undefined ? { maxArchiveBytes } : {}),
    ...(maxReceiptBytes !== undefined ? { maxReceiptBytes } : {}),
  };

  const rawFailOnBudget: unknown = safeReadProp(
    rawOptions,
    'failOnBudget',
    'release diff options.failOnBudget',
  );
  if (rawFailOnBudget !== undefined && typeof rawFailOnBudget !== 'boolean') {
    throw new Error(
      `Invalid failOnBudget "${formatUntrustedValue(rawFailOnBudget)}" (expected boolean).`,
    );
  }
  const failOnBudget = rawFailOnBudget === true;
  const rawMaxJsRawDeltaKbVal: unknown = safeReadProp(
    rawOptions,
    'maxJsRawDeltaKb',
    'release diff options.maxJsRawDeltaKb',
  );
  const maxJsRawDeltaKb = (rawMaxJsRawDeltaKbVal !== undefined ? rawMaxJsRawDeltaKbVal : null) as
    | number
    | null;
  const rawMaxJsGzipDeltaKbVal: unknown = safeReadProp(
    rawOptions,
    'maxJsGzipDeltaKb',
    'release diff options.maxJsGzipDeltaKb',
  );
  const maxJsGzipDeltaKb = (rawMaxJsGzipDeltaKbVal !== undefined ? rawMaxJsGzipDeltaKbVal : null) as
    | number
    | null;

  const rawPreVerifiedHead: unknown = safeReadProp(
    rawOptions,
    'preVerifiedHeadArchive',
    'release diff options.preVerifiedHeadArchive',
  );
  const effectiveMaxManifest =
    maxManifestBytes !== undefined ? maxManifestBytes : MAX_MANIFEST_FILE_BYTES;
  const effectiveMaxArchive =
    maxArchiveBytes !== undefined ? maxArchiveBytes : MAX_ARCHIVE_FILE_BYTES;

  const baseLoaded = loadManifestFromReleaseInput(resolvedBasePath, loadOpts);
  const headLoaded =
    (rawPreVerifiedHead !== undefined &&
    Number.isSafeInteger(effectiveMaxManifest) &&
    effectiveMaxManifest > 0 &&
    Number.isSafeInteger(effectiveMaxArchive) &&
    effectiveMaxArchive > 0
      ? tryLoadPreVerifiedHeadArchive(
          resolvedHeadPath,
          rawPreVerifiedHead,
          effectiveMaxManifest,
          effectiveMaxArchive,
        )
      : null) ?? loadManifestFromReleaseInput(resolvedHeadPath, loadOpts);

  return diffReleaseManifests(baseLoaded.manifest, headLoaded.manifest, {
    budgets,
    thresholds: {
      failOnBudget,
      maxJsRawDeltaKb,
      maxJsGzipDeltaKb,
    },
    baseMeta: {
      inputPath: baseLoaded.resolvedPath,
      inputKind: baseLoaded.inputKind,
    },
    headMeta: {
      inputPath: headLoaded.resolvedPath,
      inputKind: headLoaded.inputKind,
    },
  });
}

function formatSignedBytes(bytes: number): string {
  if (bytes > 0) {
    return `+${bytes} B`;
  }
  return `${bytes} B`;
}

function formatSignedDecimalKb(kb: number): string {
  const fixed = formatFiniteFixedNoNegZero(kb, 2);
  if (fixed === 'n/a') {
    return 'n/a';
  }
  if (kb > 0 && !/^0(?:\.0+)?$/.test(fixed)) {
    return `+${fixed}`;
  }
  return fixed;
}

function formatSignedExactKb(kb: number): string {
  const prefix = kb > 0 ? '+' : '';
  return `${prefix}${kb} kB`;
}

function formatSignedPct(pct: number | null): string {
  if (pct === null) {
    return 'n/a';
  }
  const fixed = formatFiniteFixedNoNegZero(pct, 2);
  if (fixed === 'n/a') {
    return 'n/a';
  }
  if (pct > 0 && !/^0(?:\.0+)?$/.test(fixed)) {
    return `+${fixed}%`;
  }
  return `${fixed}%`;
}

function formatSignedCount(delta: number): string {
  if (delta > 0) {
    return `+${delta}`;
  }
  return String(delta);
}

function formatUtilizationPct(pct: number | null): string {
  if (pct === null) {
    return 'n/a';
  }
  const fixed = formatFiniteFixedNoNegZero(pct, 2);
  return fixed === 'n/a' ? 'n/a' : `${fixed}%`;
}

export function formatDiffUsage(): string {
  return [
    'Usage:',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/diff.ts --base <path> [--head <path>] [options]',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/diff.ts <base-path> [<head-path>] [options]',
    '',
    'Inputs (<base-path> and <head-path> each accept):',
    '  - Regular build-manifest.json file (<= 4 MiB)',
    '  - Regular release directory containing build-manifest.json (e.g. ./dist)',
    '  - Regular deterministic .tar.gz release archive (<= 64 MiB)',
    '  - Regular release handoff bundle directory containing receipt.json (e.g. .vite/release/handoff-v0.1.0)',
    '',
    'Options:',
    '  --base <path>                    Baseline release input (manifest JSON, dist dir, .tar.gz, or handoff bundle dir)',
    '  --head <path>                    Target release input (default: <repoRoot>/dist)',
    '  --fail-on-budget                 Exit 1 if head build violates any release size budget',
    '  --max-js-raw-delta-kb <kB>       Exit 1 if total JS raw delta exceeds <kB> (finite >= 0)',
    '  --max-js-gzip-delta-kb <kB>      Exit 1 if total JS gzip9 delta exceeds <kB> (finite >= 0)',
    '  --format <human|json|markdown>   Output format (default: human; mutually exclusive with --json)',
    '  --json                           Emit machine-readable ReleaseDiffReport JSON to stdout (alias for --format json)',
    '  -h, --help                       Show this help message',
  ].join('\n');
}

function formatHumanFixed2(value: unknown): string {
  return formatFiniteFixedNoNegZero(value, 2);
}

function formatHumanSignedDecimalKb(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? formatSignedDecimalKb(value)
    : 'n/a';
}

function formatHumanSignedPct(value: unknown): string {
  if (value === null) {
    return 'n/a';
  }
  return typeof value === 'number' && Number.isFinite(value) ? formatSignedPct(value) : 'n/a';
}

function formatHumanUtilPct(value: unknown): string {
  if (value === null) {
    return 'n/a';
  }
  return typeof value === 'number' && Number.isFinite(value) ? formatUtilizationPct(value) : 'n/a';
}

function formatHumanSignedCount(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? formatSignedCount(value) : 'n/a';
}

function formatHumanBytesAsKb(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? formatFiniteFixedNoNegZero(toDecimalKb(value), 2)
    : 'n/a';
}

export function formatDiffHumanReport(report: ReleaseDiffReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release diff report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release diff report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release diff report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const reqObj = (
    container: Readonly<Record<string, unknown>>,
    key: string,
    label: string,
  ): Readonly<Record<string, unknown>> => {
    const val = safeReadProp(container, key, `release diff ${label}`);
    if (!isPlainObject(val)) {
      throw new Error(
        `Invalid release diff ${label} "${formatUntrustedValue(val)}" (expected plain object).`,
      );
    }
    return val;
  };

  const baseMeta = reqObj(rawReport, 'base', 'report.base');
  const headMeta = reqObj(rawReport, 'head', 'report.head');
  const summaryObj = reqObj(rawReport, 'summary', 'report.summary');
  const totalsRaw = reqObj(rawReport, 'totalsDiff', 'report.totalsDiff');
  const headBudgetsRaw = reqObj(rawReport, 'headBudgets', 'report.headBudgets');
  const gatesRaw = reqObj(rawReport, 'gates', 'report.gates');

  const tdFileCount = reqObj(totalsRaw, 'fileCount', 'report.totalsDiff.fileCount');
  const tdRawBytes = reqObj(totalsRaw, 'rawBytes', 'report.totalsDiff.rawBytes');
  const tdGzipBytes = reqObj(totalsRaw, 'gzipBytes', 'report.totalsDiff.gzipBytes');
  const tdJsRaw = reqObj(totalsRaw, 'jsRawBytes', 'report.totalsDiff.jsRawBytes');
  const tdJsGzip = reqObj(totalsRaw, 'jsGzipBytes', 'report.totalsDiff.jsGzipBytes');
  const tdCssRaw = reqObj(totalsRaw, 'cssRawBytes', 'report.totalsDiff.cssRawBytes');
  const tdCssGzip = reqObj(totalsRaw, 'cssGzipBytes', 'report.totalsDiff.cssGzipBytes');
  const tdHtmlRaw = reqObj(totalsRaw, 'htmlRawBytes', 'report.totalsDiff.htmlRawBytes');
  const tdHtmlGzip = reqObj(totalsRaw, 'htmlGzipBytes', 'report.totalsDiff.htmlGzipBytes');
  const tdBudgets = reqObj(totalsRaw, 'budgets', 'report.totalsDiff.budgets');
  const bJsRaw = reqObj(tdBudgets, 'jsRaw', 'report.totalsDiff.budgets.jsRaw');
  const bJsGzip = reqObj(tdBudgets, 'jsGzip', 'report.totalsDiff.budgets.jsGzip');
  const bCssRaw = reqObj(tdBudgets, 'cssRaw', 'report.totalsDiff.budgets.cssRaw');
  const bCssGzip = reqObj(tdBudgets, 'cssGzip', 'report.totalsDiff.budgets.cssGzip');

  const rawChunkDiffs = assertDensePlainArray(
    safeReadProp(rawReport, 'chunkDiffs', 'release diff report.chunkDiffs'),
    'release diff report.chunkDiffs',
  );
  const rawNonJsDiffs = assertDensePlainArray(
    safeReadProp(rawReport, 'nonJsFileDiffs', 'release diff report.nonJsFileDiffs'),
    'release diff report.nonJsFileDiffs',
  );
  const headBudgetViolations = assertDensePlainArray(
    safeReadProp(headBudgetsRaw, 'violations', 'release diff report.headBudgets.violations'),
    'release diff report.headBudgets.violations',
  );
  const rawGateChecks = assertDensePlainArray(
    safeReadProp(gatesRaw, 'checks', 'release diff report.gates.checks'),
    'release diff report.gates.checks',
  );

  const rp = (
    container: Readonly<Record<string, unknown>>,
    key: string,
    label: string,
  ): unknown => safeReadProp(container, key, `release diff ${label}`);

  const formatMeta = (label: string, meta: Readonly<Record<string, unknown>>): string => {
    const ml = `report.${label.toLowerCase()}`;
    const pkgName = formatUntrustedValue(rp(meta, 'packageName', `${ml}.packageName`));
    const pkgVer = formatUntrustedValue(rp(meta, 'packageVersion', `${ml}.packageVersion`));
    const rawKind = rp(meta, 'inputKind', `${ml}.inputKind`);
    const kindStr =
      rawKind === null || rawKind === undefined ? 'manifest' : formatUntrustedValue(rawKind);
    const rawPath = rp(meta, 'inputPath', `${ml}.inputPath`);
    const pathStr =
      rawPath === null || rawPath === undefined ? 'in-memory' : formatUntrustedValue(rawPath);
    const aggSha = formatUntrustedValue(rp(meta, 'aggregateSha256', `${ml}.aggregateSha256`)).slice(0, 16);
    return `${label} : ${pkgName}@${pkgVer} (${kindStr}: ${pathStr}) [${aggSha}]`;
  };

  const lines: string[] = [];
  lines.push(`Nightcodex Release Size & Budget Diff — ${rawOk ? 'PASS' : 'FAIL'}`);
  lines.push(formatMeta('Base', baseMeta));
  lines.push(formatMeta('Head', headMeta));
  lines.push('');

  lines.push('Totals Diff (decimal kB = B/1000):');
  lines.push(
    `  Files     : ${formatUntrustedValue(rp(tdFileCount, 'base', 'report.totalsDiff.fileCount.base'))} -> ${formatUntrustedValue(rp(tdFileCount, 'head', 'report.totalsDiff.fileCount.head'))} (${formatHumanSignedCount(rp(tdFileCount, 'delta', 'report.totalsDiff.fileCount.delta'))}, ${formatHumanSignedPct(rp(tdFileCount, 'deltaPct', 'report.totalsDiff.fileCount.deltaPct'))})`,
  );
  const pushTotalLine = (
    prefix: string,
    metric: Readonly<Record<string, unknown>>,
    budget?: { readonly obj: Readonly<Record<string, unknown>>; readonly key: string },
  ): void => {
    const core = `${prefix}${formatHumanFixed2(rp(metric, 'baseDecimalKb', 'report.totalsDiff.baseDecimalKb'))} -> ${formatHumanFixed2(rp(metric, 'headDecimalKb', 'report.totalsDiff.headDecimalKb'))} kB (${formatHumanSignedDecimalKb(rp(metric, 'deltaDecimalKb', 'report.totalsDiff.deltaDecimalKb'))} kB, ${formatHumanSignedPct(rp(metric, 'deltaPct', 'report.totalsDiff.deltaPct'))})`;
    if (budget === undefined) {
      lines.push(core);
      return;
    }
    const rawOverBudget = rp(budget.obj, 'overBudget', `report.totalsDiff.budgets.${budget.key}.overBudget`);
    if (typeof rawOverBudget !== 'boolean') {
      throw new Error(
        `Invalid release diff report.totalsDiff.budgets.${budget.key}.overBudget "${formatUntrustedValue(rawOverBudget)}" (expected boolean).`,
      );
    }
    const overStr = rawOverBudget ? ' OVER' : '';
    lines.push(
      `${core} | Budget ${formatHumanFixed2(rp(budget.obj, 'limitDecimalKb', `report.totalsDiff.budgets.${budget.key}.limitDecimalKb`))} kB | Headroom ${formatHumanSignedDecimalKb(rp(budget.obj, 'headroomDecimalKb', `report.totalsDiff.budgets.${budget.key}.headroomDecimalKb`))} kB (${formatHumanUtilPct(rp(budget.obj, 'utilizationPct', `report.totalsDiff.budgets.${budget.key}.utilizationPct`))}${overStr})`,
    );
  };

  pushTotalLine('  Total Raw : ', tdRawBytes);
  pushTotalLine('  Total Gz9 : ', tdGzipBytes);
  pushTotalLine('  JS Raw    : ', tdJsRaw, { obj: bJsRaw, key: 'jsRaw' });
  pushTotalLine('  JS Gzip9  : ', tdJsGzip, { obj: bJsGzip, key: 'jsGzip' });
  pushTotalLine('  CSS Raw   : ', tdCssRaw, { obj: bCssRaw, key: 'cssRaw' });
  pushTotalLine('  CSS Gzip9 : ', tdCssGzip, { obj: bCssGzip, key: 'cssGzip' });
  pushTotalLine('  HTML Raw  : ', tdHtmlRaw);
  pushTotalLine('  HTML Gz9  : ', tdHtmlGzip);

  lines.push('');
  let chunkWidth = 5;
  const snapChunks = rawChunkDiffs.map((chunk, idx) => {
    const cl = `report.chunkDiffs[${idx}]`;
    const chunkName = formatUntrustedValue(rp(chunk, 'chunkName', `${cl}.chunkName`));
    if (chunkName.length > chunkWidth) {
      chunkWidth = chunkName.length;
    }
    const rawOverBudget = rp(chunk, 'overBudget', `${cl}.overBudget`);
    if (typeof rawOverBudget !== 'boolean') {
      throw new Error(
        `Invalid release diff report.chunkDiffs[${idx}].overBudget "${formatUntrustedValue(rawOverBudget)}" (expected boolean).`,
      );
    }
    return {
      chunkName,
      status: formatUntrustedValue(rp(chunk, 'status', `${cl}.status`)),
      baseRaw: formatHumanBytesAsKb(rp(chunk, 'baseRawBytes', `${cl}.baseRawBytes`)),
      headRaw: formatHumanBytesAsKb(rp(chunk, 'headRawBytes', `${cl}.headRawBytes`)),
      deltaRawStr: `${formatHumanSignedDecimalKb(rp(chunk, 'deltaRawDecimalKb', `${cl}.deltaRawDecimalKb`))} (${formatHumanSignedPct(rp(chunk, 'deltaRawPct', `${cl}.deltaRawPct`))})`,
      deltaGzipStr: `${formatHumanSignedDecimalKb(rp(chunk, 'deltaGzipDecimalKb', `${cl}.deltaGzipDecimalKb`))} (${formatHumanSignedPct(rp(chunk, 'deltaGzipPct', `${cl}.deltaGzipPct`))})`,
      rawHeadroom: formatHumanSignedDecimalKb(rp(chunk, 'rawHeadroomDecimalKb', `${cl}.rawHeadroomDecimalKb`)),
      gzipHeadroom: formatHumanSignedDecimalKb(rp(chunk, 'gzipHeadroomDecimalKb', `${cl}.gzipHeadroomDecimalKb`)),
      overBudget: rawOverBudget,
    };
  });
  const chunkHeader = [
    'Chunk'.padEnd(chunkWidth),
    'Status'.padEnd(9),
    'Base Raw'.padStart(10),
    'Head Raw'.padStart(10),
    'Delta Raw'.padStart(18),
    'Delta Gz9'.padStart(18),
    'Raw Headrm'.padStart(11),
    'Gz9 Headrm'.padStart(11),
    'Budget',
  ].join('  ');
  lines.push('JS Chunks:');
  lines.push(chunkHeader);
  lines.push('-'.repeat(chunkHeader.length));
  for (const chunk of snapChunks) {
    lines.push(
      [
        chunk.chunkName.padEnd(chunkWidth),
        chunk.status.padEnd(9),
        chunk.baseRaw.padStart(10),
        chunk.headRaw.padStart(10),
        chunk.deltaRawStr.padStart(18),
        chunk.deltaGzipStr.padStart(18),
        chunk.rawHeadroom.padStart(11),
        chunk.gzipHeadroom.padStart(11),
        chunk.overBudget ? 'OVER' : 'OK',
      ].join('  '),
    );
  }
  lines.push('-'.repeat(chunkHeader.length));
  lines.push(
    `Summary: ${formatUntrustedValue(rp(summaryObj, 'addedChunks', 'report.summary.addedChunks'))} added, ${formatUntrustedValue(rp(summaryObj, 'removedChunks', 'report.summary.removedChunks'))} removed, ${formatUntrustedValue(rp(summaryObj, 'regressedChunks', 'report.summary.regressedChunks'))} regressed, ${formatUntrustedValue(rp(summaryObj, 'improvedChunks', 'report.summary.improvedChunks'))} improved, ${formatUntrustedValue(rp(summaryObj, 'unchangedChunks', 'report.summary.unchangedChunks'))} unchanged (${formatUntrustedValue(rp(summaryObj, 'overBudgetChunks', 'report.summary.overBudgetChunks'))} over budget)`,
  );

  if (rawNonJsDiffs.length > 0) {
    lines.push('');
    let pathWidth = 4;
    const snapNonJs = rawNonJsDiffs.map((file, idx) => {
      const fl = `report.nonJsFileDiffs[${idx}]`;
      const filePath = formatUntrustedValue(rp(file, 'path', `${fl}.path`));
      if (filePath.length > pathWidth) {
        pathWidth = filePath.length;
      }
      return {
        path: filePath,
        kind: formatUntrustedValue(rp(file, 'kind', `${fl}.kind`)),
        status: formatUntrustedValue(rp(file, 'status', `${fl}.status`)),
        baseRaw: formatHumanBytesAsKb(rp(file, 'baseRawBytes', `${fl}.baseRawBytes`)),
        headRaw: formatHumanBytesAsKb(rp(file, 'headRawBytes', `${fl}.headRawBytes`)),
        deltaRawStr: `${formatHumanSignedDecimalKb(rp(file, 'deltaRawDecimalKb', `${fl}.deltaRawDecimalKb`))} (${formatHumanSignedPct(rp(file, 'deltaRawPct', `${fl}.deltaRawPct`))})`,
        deltaGzipStr: `${formatHumanSignedDecimalKb(rp(file, 'deltaGzipDecimalKb', `${fl}.deltaGzipDecimalKb`))} (${formatHumanSignedPct(rp(file, 'deltaGzipPct', `${fl}.deltaGzipPct`))})`,
      };
    });
    const nonJsHeader = [
      'Path'.padEnd(pathWidth),
      'Kind'.padEnd(8),
      'Status'.padEnd(9),
      'Base Raw'.padStart(10),
      'Head Raw'.padStart(10),
      'Delta Raw'.padStart(18),
      'Delta Gz9'.padStart(18),
    ].join('  ');
    lines.push('Non-JS Artifacts:');
    lines.push(nonJsHeader);
    lines.push('-'.repeat(nonJsHeader.length));
    for (const file of snapNonJs) {
      lines.push(
        [
          file.path.padEnd(pathWidth),
          file.kind.padEnd(8),
          file.status.padEnd(9),
          file.baseRaw.padStart(10),
          file.headRaw.padStart(10),
          file.deltaRawStr.padStart(18),
          file.deltaGzipStr.padStart(18),
        ].join('  '),
      );
    }
  }

  lines.push('');
  const rawHeadBudgetsOk = rp(headBudgetsRaw, 'ok', 'report.headBudgets.ok');
  if (typeof rawHeadBudgetsOk !== 'boolean') {
    throw new Error(
      `Invalid release diff report.headBudgets.ok "${formatUntrustedValue(rawHeadBudgetsOk)}" (expected boolean).`,
    );
  }
  const rawGatesOk = rp(gatesRaw, 'ok', 'report.gates.ok');
  if (typeof rawGatesOk !== 'boolean') {
    throw new Error(
      `Invalid release diff report.gates.ok "${formatUntrustedValue(rawGatesOk)}" (expected boolean).`,
    );
  }
  const snapGateChecks = rawGateChecks.map((check, idx) => {
    const rawCheckOk = rp(check, 'ok', `report.gates.checks[${idx}].ok`);
    if (typeof rawCheckOk !== 'boolean') {
      throw new Error(
        `Invalid release diff report.gates.checks[${idx}].ok "${formatUntrustedValue(rawCheckOk)}" (expected boolean).`,
      );
    }
    return {
      ok: rawCheckOk,
      message: formatUntrustedValue(rp(check, 'message', `report.gates.checks[${idx}].message`)),
    };
  });
  if (rawHeadBudgetsOk) {
    lines.push(
      `Head Budgets : PASS (${formatUntrustedValue(rp(headBudgetsRaw, 'evaluatedChunkCount', 'report.headBudgets.evaluatedChunkCount'))} JS chunks + JS/CSS totals within ceilings)`,
    );
  } else {
    lines.push(`Head Budgets : FAIL (${headBudgetViolations.length} violation(s))`);
    for (let i = 0; i < headBudgetViolations.length; i += 1) {
      lines.push(
        `  - ${formatUntrustedValue(rp(headBudgetViolations[i]!, 'message', `report.headBudgets.violations[${i}].message`))}`,
      );
    }
  }

  if (snapGateChecks.length > 0) {
    lines.push(`Gates        : ${rawGatesOk ? 'PASS' : 'FAIL'}`);
    for (const check of snapGateChecks) {
      lines.push(`  - [${check.ok ? 'PASS' : 'FAIL'}] ${check.message}`);
    }
  }

  return lines.join('\n');
}

const MD_CONTROL_AND_BIDI_RE =
  /[\x00-\x1f\x7f\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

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
  if (cleaned.length === 0) {
    return 'n/a';
  }
  return `\`${cleaned}\``;
}

function sanitizeMdTableCodeCell(raw: unknown): string {
  const cleaned = stripMdControls(raw)
    .replace(/`/g, "'")
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\\+\|?|\|/g, (match) =>
      match.endsWith('|') ? `${match.slice(0, -1)}${match.slice(0, -1)}\\|` : match,
    );
  if (cleaned.length === 0) {
    return 'n/a';
  }
  return `\`${cleaned}\``;
}

function sanitizeMdTableCell(raw: unknown): string {
  const escaped = sanitizeMdPlainText(raw);
  return escaped.length === 0 ? '-' : escaped;
}

function formatMdBytesAsKb(bytes: unknown): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) {
    return 'n/a';
  }
  return formatMdKb(toDecimalKb(bytes));
}

function formatMdKb(value: unknown): string {
  return formatFiniteFixedNoNegZero(value, 2);
}

function formatMdSignedKb(value: unknown): string {
  const fixed = formatFiniteFixedNoNegZero(value, 2);
  if (fixed === 'n/a') {
    return fixed;
  }
  return typeof value === 'number' && value > 0 && !/^0(?:\.0+)?$/.test(fixed)
    ? `+${fixed}`
    : fixed;
}

function formatMdSignedPct(value: unknown): string {
  const fixed = formatFiniteFixedNoNegZero(value, 2);
  if (fixed === 'n/a') {
    return fixed;
  }
  return typeof value === 'number' && value > 0 && !/^0(?:\.0+)?$/.test(fixed)
    ? `+${fixed}%`
    : `${fixed}%`;
}

function formatMdUtilPct(value: unknown): string {
  const fixed = formatFiniteFixedNoNegZero(value, 2);
  return fixed === 'n/a' ? fixed : `${fixed}%`;
}

function formatMdCount(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  return String(normalizeZero(value));
}

function formatMdSignedCount(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  const norm = normalizeZero(value);
  return norm > 0 ? `+${norm}` : String(norm);
}

function formatMdInputKind(kind: unknown): string {
  if (
    kind === 'manifest-file' ||
    kind === 'dist-dir' ||
    kind === 'tar-gz' ||
    kind === 'bundle-dir'
  ) {
    return kind;
  }
  return 'manifest';
}

function assertDensePlainArray(value: unknown, label: string): readonly Record<string, unknown>[] {
  const entries = safeReadDenseArray(value, label);
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const item: unknown = entries[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid ${label}[${i}] "${formatUntrustedValue(item)}" (expected plain object).`,
      );
    }
    out.push(item);
  }
  return out;
}

export function formatDiffMarkdownReport(
  report: ReleaseDiffReport,
  options?: FormatDiffMarkdownOptions,
): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release diff report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release diff report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release diff report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const ok = rawOk;
  const mrp = (
    container: Readonly<Record<string, unknown>>,
    key: string,
    label: string,
  ): unknown => safeReadProp(container, key, `release diff ${label}`);

  const requiredObjects: Record<
    'base' | 'head' | 'summary' | 'totalsDiff' | 'headBudgets' | 'gates',
    Readonly<Record<string, unknown>>
  > = {} as Record<
    'base' | 'head' | 'summary' | 'totalsDiff' | 'headBudgets' | 'gates',
    Readonly<Record<string, unknown>>
  >;
  for (const requiredObjKey of ['base', 'head', 'summary', 'totalsDiff', 'headBudgets', 'gates'] as const) {
    const val = mrp(rawReport, requiredObjKey, `report.${requiredObjKey}`);
    if (!isPlainObject(val)) {
      throw new Error(
        `Invalid release diff report.${requiredObjKey} "${formatUntrustedValue(val)}" (expected plain object).`,
      );
    }
    requiredObjects[requiredObjKey] = val;
  }
  const baseMeta = requiredObjects.base;
  const headMeta = requiredObjects.head;
  const summaryObj = requiredObjects.summary;
  const totalsDiffRaw = requiredObjects.totalsDiff;
  const totalsFields: Record<string, Readonly<Record<string, unknown>>> = {};
  for (const tdKey of [
    'fileCount',
    'rawBytes',
    'gzipBytes',
    'jsRawBytes',
    'jsGzipBytes',
    'cssRawBytes',
    'cssGzipBytes',
    'htmlRawBytes',
    'htmlGzipBytes',
    'budgets',
  ] as const) {
    const val = mrp(totalsDiffRaw, tdKey, `report.totalsDiff.${tdKey}`);
    if (!isPlainObject(val)) {
      throw new Error(
        `Invalid release diff report.totalsDiff.${tdKey} "${formatUntrustedValue(val)}" (expected plain object).`,
      );
    }
    totalsFields[tdKey] = val;
  }
  const budgetsRaw = totalsFields['budgets']!;
  const budgetHeadrooms: Record<'jsRaw' | 'jsGzip' | 'cssRaw' | 'cssGzip', TotalBudgetHeadroom> = {} as Record<
    'jsRaw' | 'jsGzip' | 'cssRaw' | 'cssGzip',
    TotalBudgetHeadroom
  >;
  for (const bKey of ['jsRaw', 'jsGzip', 'cssRaw', 'cssGzip'] as const) {
    const val = mrp(budgetsRaw, bKey, `report.totalsDiff.budgets.${bKey}`);
    if (!isPlainObject(val)) {
      throw new Error(
        `Invalid release diff report.totalsDiff.budgets.${bKey} "${formatUntrustedValue(val)}" (expected plain object).`,
      );
    }
    const rawOverBudget = mrp(val, 'overBudget', `report.totalsDiff.budgets.${bKey}.overBudget`);
    if (typeof rawOverBudget !== 'boolean') {
      throw new Error(
        `Invalid release diff report.totalsDiff.budgets.${bKey}.overBudget "${formatUntrustedValue(rawOverBudget)}" (expected boolean).`,
      );
    }
    budgetHeadrooms[bKey] = {
      limitBytes: mrp(val, 'limitBytes', `report.totalsDiff.budgets.${bKey}.limitBytes`) as number,
      limitDecimalKb: mrp(val, 'limitDecimalKb', `report.totalsDiff.budgets.${bKey}.limitDecimalKb`) as number,
      headBytes: mrp(val, 'headBytes', `report.totalsDiff.budgets.${bKey}.headBytes`) as number,
      headDecimalKb: mrp(val, 'headDecimalKb', `report.totalsDiff.budgets.${bKey}.headDecimalKb`) as number,
      headroomBytes: mrp(val, 'headroomBytes', `report.totalsDiff.budgets.${bKey}.headroomBytes`) as number,
      headroomDecimalKb: mrp(val, 'headroomDecimalKb', `report.totalsDiff.budgets.${bKey}.headroomDecimalKb`) as number,
      utilizationPct: mrp(val, 'utilizationPct', `report.totalsDiff.budgets.${bKey}.utilizationPct`) as number | null,
      overBudget: rawOverBudget,
    };
  }
  const snapByteMetric = (m: Readonly<Record<string, unknown>>, label: string): ByteMetricDiff => ({
    baseBytes: mrp(m, 'baseBytes', `${label}.baseBytes`) as number,
    headBytes: mrp(m, 'headBytes', `${label}.headBytes`) as number,
    deltaBytes: mrp(m, 'deltaBytes', `${label}.deltaBytes`) as number,
    baseDecimalKb: mrp(m, 'baseDecimalKb', `${label}.baseDecimalKb`) as number,
    headDecimalKb: mrp(m, 'headDecimalKb', `${label}.headDecimalKb`) as number,
    deltaDecimalKb: mrp(m, 'deltaDecimalKb', `${label}.deltaDecimalKb`) as number,
    deltaPct: mrp(m, 'deltaPct', `${label}.deltaPct`) as number | null,
  });
  const fcRaw = totalsFields['fileCount']!;
  const totalsDiffSnapshot = {
    fileCount: {
      base: mrp(fcRaw, 'base', 'report.totalsDiff.fileCount.base') as number,
      head: mrp(fcRaw, 'head', 'report.totalsDiff.fileCount.head') as number,
      delta: mrp(fcRaw, 'delta', 'report.totalsDiff.fileCount.delta') as number,
      deltaPct: mrp(fcRaw, 'deltaPct', 'report.totalsDiff.fileCount.deltaPct') as number | null,
    },
    rawBytes: snapByteMetric(totalsFields['rawBytes']!, 'report.totalsDiff.rawBytes'),
    gzipBytes: snapByteMetric(totalsFields['gzipBytes']!, 'report.totalsDiff.gzipBytes'),
    jsRawBytes: snapByteMetric(totalsFields['jsRawBytes']!, 'report.totalsDiff.jsRawBytes'),
    jsGzipBytes: snapByteMetric(totalsFields['jsGzipBytes']!, 'report.totalsDiff.jsGzipBytes'),
    cssRawBytes: snapByteMetric(totalsFields['cssRawBytes']!, 'report.totalsDiff.cssRawBytes'),
    cssGzipBytes: snapByteMetric(totalsFields['cssGzipBytes']!, 'report.totalsDiff.cssGzipBytes'),
    htmlRawBytes: snapByteMetric(totalsFields['htmlRawBytes']!, 'report.totalsDiff.htmlRawBytes'),
    htmlGzipBytes: snapByteMetric(totalsFields['htmlGzipBytes']!, 'report.totalsDiff.htmlGzipBytes'),
    budgets: budgetHeadrooms,
  };

  const chunkDiffsRaw = assertDensePlainArray(
    mrp(rawReport, 'chunkDiffs', 'report.chunkDiffs'),
    'release diff report.chunkDiffs',
  );
  const nonJsFileDiffsRaw = assertDensePlainArray(
    mrp(rawReport, 'nonJsFileDiffs', 'report.nonJsFileDiffs'),
    'release diff report.nonJsFileDiffs',
  );
  const headBudgetsRaw = requiredObjects.headBudgets;
  const headBudgetViolationsRaw = assertDensePlainArray(
    mrp(headBudgetsRaw, 'violations', 'report.headBudgets.violations'),
    'release diff report.headBudgets.violations',
  );
  const headBudgetsOkRaw = mrp(headBudgetsRaw, 'ok', 'report.headBudgets.ok');
  if (typeof headBudgetsOkRaw !== 'boolean') {
    throw new Error(
      `Invalid release diff report.headBudgets.ok "${formatUntrustedValue(headBudgetsOkRaw)}" (expected boolean).`,
    );
  }
  const headBudgetsOk = headBudgetsOkRaw;
  const headBudgetsEvaluatedChunkCount = mrp(
    headBudgetsRaw,
    'evaluatedChunkCount',
    'report.headBudgets.evaluatedChunkCount',
  );
  const gatesRaw = requiredObjects.gates;
  const gateChecksRaw = assertDensePlainArray(
    mrp(gatesRaw, 'checks', 'report.gates.checks'),
    'release diff report.gates.checks',
  );
  const gatesOkRaw = mrp(gatesRaw, 'ok', 'report.gates.ok');
  if (typeof gatesOkRaw !== 'boolean') {
    throw new Error(
      `Invalid release diff report.gates.ok "${formatUntrustedValue(gatesOkRaw)}" (expected boolean).`,
    );
  }
  const gatesOk = gatesOkRaw;

  let includeInputPaths = false;
  let includeUnchangedChunks = true;
  let includeNonJs = true;
  if (options !== undefined) {
    const rawOptions: unknown = options;
    if (!isPlainObject(rawOptions)) {
      throw new Error(
        `Invalid formatDiffMarkdownReport options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
      );
    }
    const rawIncludeInputPaths = safeReadProp(
      rawOptions,
      'includeInputPaths',
      'formatDiffMarkdownReport options.includeInputPaths',
    );
    if (rawIncludeInputPaths !== undefined) {
      if (typeof rawIncludeInputPaths !== 'boolean') {
        throw new Error(
          `Invalid includeInputPaths "${formatUntrustedValue(rawIncludeInputPaths)}" (expected boolean).`,
        );
      }
      includeInputPaths = rawIncludeInputPaths;
    }
    const rawIncludeUnchangedChunks = safeReadProp(
      rawOptions,
      'includeUnchangedChunks',
      'formatDiffMarkdownReport options.includeUnchangedChunks',
    );
    if (rawIncludeUnchangedChunks !== undefined) {
      if (typeof rawIncludeUnchangedChunks !== 'boolean') {
        throw new Error(
          `Invalid includeUnchangedChunks "${formatUntrustedValue(rawIncludeUnchangedChunks)}" (expected boolean).`,
        );
      }
      includeUnchangedChunks = rawIncludeUnchangedChunks;
    }
    const rawIncludeNonJs = safeReadProp(
      rawOptions,
      'includeNonJs',
      'formatDiffMarkdownReport options.includeNonJs',
    );
    if (rawIncludeNonJs !== undefined) {
      if (typeof rawIncludeNonJs !== 'boolean') {
        throw new Error(
          `Invalid includeNonJs "${formatUntrustedValue(rawIncludeNonJs)}" (expected boolean).`,
        );
      }
      includeNonJs = rawIncludeNonJs;
    }
  }

  const lines: string[] = [];
  const overallStatus = ok ? 'PASS' : 'FAIL';
  lines.push(`# Nightcodex Release Size & Budget Diff — ${overallStatus}`);
  lines.push('');

  const formatMetaLine = (label: string, meta: Readonly<Record<string, unknown>>): string => {
    const ml = `report.${label.toLowerCase()}`;
    const cleanPkgName = stripMdControls(mrp(meta, 'packageName', `${ml}.packageName`));
    const cleanPkgVer = stripMdControls(mrp(meta, 'packageVersion', `${ml}.packageVersion`));
    const pkgTag =
      cleanPkgName.length === 0 && cleanPkgVer.length === 0
        ? 'n/a'
        : sanitizeMdCodeSpan(`${cleanPkgName}@${cleanPkgVer}`);
    const kindTag = sanitizeMdCodeSpan(formatMdInputKind(mrp(meta, 'inputKind', `${ml}.inputKind`)));
    const cleanSha = stripMdControls(mrp(meta, 'aggregateSha256', `${ml}.aggregateSha256`)).slice(0, 16);
    const shaShort = cleanSha.length > 0 ? sanitizeMdCodeSpan(cleanSha) : 'n/a';
    const rawInputPath = mrp(meta, 'inputPath', `${ml}.inputPath`);
    const cleanInputPath =
      includeInputPaths && typeof rawInputPath === 'string' ? stripMdControls(rawInputPath) : '';
    const pathPart = cleanInputPath.length > 0 ? `, ${sanitizeMdCodeSpan(cleanInputPath)}` : '';
    return `- **${label}**: ${pkgTag} (${kindTag}${pathPart}) [${shaShort}]`;
  };

  lines.push(`- **Status**: \`${overallStatus}\``);
  lines.push(formatMetaLine('Base', baseMeta));
  lines.push(formatMetaLine('Head', headMeta));

  const totalsDiff = totalsDiffSnapshot;
  lines.push('');
  lines.push('## Totals & Budget Headroom');
  lines.push('');
  lines.push('| Metric | Base | Head | Delta | Delta % | Budget | Headroom | Util | Status |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  lines.push(
    `| Files | ${formatMdCount(totalsDiff.fileCount.base)} | ${formatMdCount(totalsDiff.fileCount.head)} | ${formatMdSignedCount(totalsDiff.fileCount.delta)} | ${formatMdSignedPct(totalsDiff.fileCount.deltaPct)} | - | - | - | - |`,
  );

  const pushByteMetricRow = (
    metricLabel: string,
    metric: ByteMetricDiff,
    budget: TotalBudgetHeadroom | null,
  ): void => {
    const baseStr = `${formatMdKb(metric.baseDecimalKb)} kB`;
    const headStr = `${formatMdKb(metric.headDecimalKb)} kB`;
    const deltaStr = `${formatMdSignedKb(metric.deltaDecimalKb)} kB`;
    const deltaPctStr = formatMdSignedPct(metric.deltaPct);
    if (budget === null) {
      lines.push(`| ${metricLabel} | ${baseStr} | ${headStr} | ${deltaStr} | ${deltaPctStr} | - | - | - | - |`);
      return;
    }
    const budgetStr = `${formatMdKb(budget.limitDecimalKb)} kB`;
    const headroomStr = `${formatMdSignedKb(budget.headroomDecimalKb)} kB`;
    const utilStr = formatMdUtilPct(budget.utilizationPct);
    const statusStr = budget.overBudget ? 'OVER' : 'OK';
    lines.push(
      `| ${metricLabel} | ${baseStr} | ${headStr} | ${deltaStr} | ${deltaPctStr} | ${budgetStr} | ${headroomStr} | ${utilStr} | ${statusStr} |`,
    );
  };

  pushByteMetricRow('Total Raw', totalsDiff.rawBytes, null);
  pushByteMetricRow('Total Gzip9', totalsDiff.gzipBytes, null);
  pushByteMetricRow('JS Raw', totalsDiff.jsRawBytes, totalsDiff.budgets.jsRaw);
  pushByteMetricRow('JS Gzip9', totalsDiff.jsGzipBytes, totalsDiff.budgets.jsGzip);
  pushByteMetricRow('CSS Raw', totalsDiff.cssRawBytes, totalsDiff.budgets.cssRaw);
  pushByteMetricRow('CSS Gzip9', totalsDiff.cssGzipBytes, totalsDiff.budgets.cssGzip);
  pushByteMetricRow('HTML Raw', totalsDiff.htmlRawBytes, null);
  pushByteMetricRow('HTML Gzip9', totalsDiff.htmlGzipBytes, null);

  lines.push('');
  lines.push('## JS Chunks');
  lines.push('');
  const chunkSnapshots = chunkDiffsRaw.map((chunk, i) => {
    const rawOverBudget = mrp(chunk, 'overBudget', `report.chunkDiffs[${i}].overBudget`);
    if (typeof rawOverBudget !== 'boolean') {
      throw new Error(
        `Invalid release diff report.chunkDiffs[${i}].overBudget "${formatUntrustedValue(rawOverBudget)}" (expected boolean).`,
      );
    }
    return {
      chunk,
      index: i,
      status: mrp(chunk, 'status', `report.chunkDiffs[${i}].status`),
      overBudget: rawOverBudget,
    };
  });
  const visibleChunks = includeUnchangedChunks
    ? chunkSnapshots
    : chunkSnapshots.filter((entry) => entry.status !== 'unchanged');
  const omittedUnchangedCount = chunkSnapshots.length - visibleChunks.length;

  if (visibleChunks.length > 0) {
    lines.push(
      '| Chunk | Status | Base Raw (kB) | Head Raw (kB) | Delta Raw (kB) | Delta Gzip9 (kB) | Raw Headroom (kB) | Gzip9 Headroom (kB) | Budget |',
    );
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const { chunk, index: i, status, overBudget } of visibleChunks) {
      const prefix = `report.chunkDiffs[${i}]`;
      const baseRawStr = formatMdBytesAsKb(mrp(chunk, 'baseRawBytes', `${prefix}.baseRawBytes`));
      const headRawStr = formatMdBytesAsKb(mrp(chunk, 'headRawBytes', `${prefix}.headRawBytes`));
      const deltaRawStr = `${formatMdSignedKb(mrp(chunk, 'deltaRawDecimalKb', `${prefix}.deltaRawDecimalKb`))} (${formatMdSignedPct(mrp(chunk, 'deltaRawPct', `${prefix}.deltaRawPct`))})`;
      const deltaGzipStr = `${formatMdSignedKb(mrp(chunk, 'deltaGzipDecimalKb', `${prefix}.deltaGzipDecimalKb`))} (${formatMdSignedPct(mrp(chunk, 'deltaGzipPct', `${prefix}.deltaGzipPct`))})`;
      const rawHeadroomStr = formatMdSignedKb(
        mrp(chunk, 'rawHeadroomDecimalKb', `${prefix}.rawHeadroomDecimalKb`),
      );
      const gzipHeadroomStr = formatMdSignedKb(
        mrp(chunk, 'gzipHeadroomDecimalKb', `${prefix}.gzipHeadroomDecimalKb`),
      );
      lines.push(
        `| ${sanitizeMdTableCodeCell(mrp(chunk, 'chunkName', `${prefix}.chunkName`))} | ${sanitizeMdTableCell(status)} | ${baseRawStr} | ${headRawStr} | ${deltaRawStr} | ${deltaGzipStr} | ${rawHeadroomStr} | ${gzipHeadroomStr} | ${overBudget ? 'OVER' : 'OK'} |`,
      );
    }
  } else {
    lines.push('_No changed JS chunks._');
  }

  if (omittedUnchangedCount > 0) {
    lines.push('');
    lines.push(`_${omittedUnchangedCount} unchanged chunk(s) omitted._`);
  }

  lines.push('');
  const sumAdded = formatMdCount(mrp(summaryObj, 'addedChunks', 'report.summary.addedChunks'));
  const sumRemoved = formatMdCount(mrp(summaryObj, 'removedChunks', 'report.summary.removedChunks'));
  const sumRegressed = formatMdCount(mrp(summaryObj, 'regressedChunks', 'report.summary.regressedChunks'));
  const sumImproved = formatMdCount(mrp(summaryObj, 'improvedChunks', 'report.summary.improvedChunks'));
  const sumUnchanged = formatMdCount(mrp(summaryObj, 'unchangedChunks', 'report.summary.unchangedChunks'));
  const sumOver = formatMdCount(mrp(summaryObj, 'overBudgetChunks', 'report.summary.overBudgetChunks'));
  lines.push(
    '- **Chunk Summary**: added=`' +
      sumAdded +
      '`, removed=`' +
      sumRemoved +
      '`, regressed=`' +
      sumRegressed +
      '`, improved=`' +
      sumImproved +
      '`, unchanged=`' +
      sumUnchanged +
      '`, overBudget=`' +
      sumOver +
      '`',
  );

  if (includeNonJs && nonJsFileDiffsRaw.length > 0) {
    lines.push('');
    lines.push('## Non-JS Artifacts');
    lines.push('');
    lines.push(
      '| Path | Kind | Status | Base Raw (kB) | Head Raw (kB) | Delta Raw (kB) | Delta Gzip9 (kB) |',
    );
    lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: |');
    for (let i = 0; i < nonJsFileDiffsRaw.length; i += 1) {
      const file = nonJsFileDiffsRaw[i]!;
      const prefix = `report.nonJsFileDiffs[${i}]`;
      const baseRawStr = formatMdBytesAsKb(mrp(file, 'baseRawBytes', `${prefix}.baseRawBytes`));
      const headRawStr = formatMdBytesAsKb(mrp(file, 'headRawBytes', `${prefix}.headRawBytes`));
      const deltaRawStr = `${formatMdSignedKb(mrp(file, 'deltaRawDecimalKb', `${prefix}.deltaRawDecimalKb`))} (${formatMdSignedPct(mrp(file, 'deltaRawPct', `${prefix}.deltaRawPct`))})`;
      const deltaGzipStr = `${formatMdSignedKb(mrp(file, 'deltaGzipDecimalKb', `${prefix}.deltaGzipDecimalKb`))} (${formatMdSignedPct(mrp(file, 'deltaGzipPct', `${prefix}.deltaGzipPct`))})`;
      lines.push(
        `| ${sanitizeMdTableCodeCell(mrp(file, 'path', `${prefix}.path`))} | ${sanitizeMdTableCell(mrp(file, 'kind', `${prefix}.kind`))} | ${sanitizeMdTableCell(mrp(file, 'status', `${prefix}.status`))} | ${baseRawStr} | ${headRawStr} | ${deltaRawStr} | ${deltaGzipStr} |`,
      );
    }
  }

  lines.push('');
  lines.push('## Head Budgets & Gates');
  lines.push('');
  if (headBudgetsOk) {
    lines.push(
      `- **Head Budgets**: \`PASS\` (${formatMdCount(headBudgetsEvaluatedChunkCount)} JS chunks + JS/CSS totals within ceilings)`,
    );
  } else {
    lines.push(
      '- **Head Budgets**: `FAIL` (' + String(headBudgetViolationsRaw.length) + ' violation(s))',
    );
    for (let i = 0; i < headBudgetViolationsRaw.length; i += 1) {
      lines.push(
        `  - ${sanitizeMdPlainText(mrp(headBudgetViolationsRaw[i]!, 'message', `report.headBudgets.violations[${i}].message`))}`,
      );
    }
  }

  const validatedGateChecks = gateChecksRaw.map((check, i) => {
    const rawCheckOk = mrp(check, 'ok', `report.gates.checks[${i}].ok`);
    if (typeof rawCheckOk !== 'boolean') {
      throw new Error(
        `Invalid release diff report.gates.checks[${i}].ok "${formatUntrustedValue(rawCheckOk)}" (expected boolean).`,
      );
    }
    return {
      ok: rawCheckOk,
      id: mrp(check, 'id', `report.gates.checks[${i}].id`),
      unit: mrp(check, 'unit', `report.gates.checks[${i}].unit`),
      actual: mrp(check, 'actual', `report.gates.checks[${i}].actual`),
      limit: mrp(check, 'limit', `report.gates.checks[${i}].limit`),
      message: mrp(check, 'message', `report.gates.checks[${i}].message`),
    };
  });

  if (validatedGateChecks.length > 0) {
    lines.push('- **Gates**: `' + (gatesOk ? 'PASS' : 'FAIL') + '`');
    lines.push('');
    lines.push('| Gate | Status | Actual | Limit | Message |');
    lines.push('| --- | --- | ---: | ---: | --- |');
    for (const check of validatedGateChecks) {
      const checkUnit = check.unit;
      const unitSuffix = checkUnit === 'kB' ? ' kB' : '';
      const actualStr =
        checkUnit === 'kB'
          ? `${formatMdSignedKb(check.actual)}${unitSuffix}`
          : formatMdCount(check.actual);
      const limitStr =
        checkUnit === 'kB'
          ? `${formatMdKb(check.limit)}${unitSuffix}`
          : formatMdCount(check.limit);
      lines.push(
        `| ${sanitizeMdTableCodeCell(check.id)} | ${check.ok ? 'PASS' : 'FAIL'} | ${actualStr} | ${limitStr} | ${sanitizeMdTableCell(check.message)} |`,
      );
    }
  }

  return lines.join('\n');
}

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined) {
    return false;
  }
  return pathsEqual(safeRealpath(entryArg), safeRealpath(THIS_FILE));
}

function runCli(): void {
  const rawArgs = process.argv.slice(2);
  const wantsJson = wantsJsonOutputFromRawArgs(rawArgs);
  try {
    const options = parseDiffCliArgs(rawArgs, REPO_ROOT);
    if (options.help) {
      process.stdout.write(`${formatDiffUsage()}\n`);
      return;
    }

    const report = runReleaseDiff(options, REPO_ROOT);
    if (options.format === 'json') {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (options.format === 'markdown') {
      process.stdout.write(`${formatDiffMarkdownReport(report)}\n`);
    } else {
      process.stdout.write(`${formatDiffHumanReport(report)}\n`);
    }

    if (!report.ok) {
      process.exitCode = 1;
    }
  } catch (err: unknown) {
    const message = formatUnknownError(err);
    if (wantsJson) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: message, errors: [message] }, null, 2)}\n`,
      );
    } else {
      process.stderr.write(`Error: ${message}\n`);
    }
    process.exitCode = 1;
  }
}

if (isMainModule()) {
  runCli();
}
