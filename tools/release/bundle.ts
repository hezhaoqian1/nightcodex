import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  assertSafeOutDir,
  bytesToDecimalKb,
  compareAscii,
  formatFiniteFixedNoNegZero,
  formatUnknownError as formatSafeUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  safeReadDenseArray,
  safeReadProp,
  validateCliArgv,
  wantsJsonFlagFromRawArgs,
} from './build';
import { parseSha256FileContent, type VerifiedArchiveManifestInfo } from './pack';
import {
  DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES,
  MAX_RECEIPT_FILE_BYTES,
  inspectPngHeaderBuffer,
  verifyReleaseReceipt,
  verifyReleaseReceiptWithManifest,
  verifyReleaseReceiptWithOptionalManifest,
  type PreVerifiedArchiveHint,
  type ReleaseReceiptVerifyReport,
  type ScreenshotKind,
  type VerifiedScreenshotRecord,
} from './verify-receipt';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

export const NORMALIZED_RECEIPT_FILENAME = 'receipt.json';
export const RELEASE_NOTES_FILENAME = 'RELEASE_NOTES.md';
export const SHA256SUMS_FILENAME = 'SHA256SUMS';
export const SCREENS_DIR_NAME = 'screens';

export const DEFAULT_MAX_MANIFEST_BYTES = 1 * 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_BUNDLE_FILE_BYTES = 128 * 1024 * 1024; // 128 MiB
export const MAX_RELEASE_NOTES_CHUNK_DIFFS = 64;
export const MAX_RELEASE_NOTES_GATES = 32;
const MAX_SHA256_SIDECAR_BYTES = 4096;
const MAX_SCREENSHOT_FILE_BYTES = 32 * 1024 * 1024; // 32 MiB
const MAX_MANIFEST_DIAGNOSTIC_ERRORS = 64;
const MAX_DIR_WALK_DEPTH = 32;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SHA256SUMS_LINE_RE = /^([0-9a-f]{64})  ([^\x00-\x1f\x7f\\]+)$/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const INVALID_FILENAME_CHARS_RE = /[\x00-\x1f\x7f<>:"/\\|?*]/;
const WINDOWS_RESERVED_BASENAME_RE =
  /^(?:(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(?:\.|$)|conin\$|conout\$)/i;

const RESERVED_ROOT_BUNDLE_NAMES_LOWER: ReadonlySet<string> = new Set([
  NORMALIZED_RECEIPT_FILENAME.toLowerCase(),
  RELEASE_NOTES_FILENAME.toLowerCase(),
  SHA256SUMS_FILENAME.toLowerCase(),
  SCREENS_DIR_NAME.toLowerCase(),
]);

const SCREENSHOT_KIND_ORDER: readonly ScreenshotKind[] = ['explore', 'battle', 'final'];

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const OPEN_READONLY_NOFOLLOW =
  fs.constants.O_RDONLY |
  (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);

export type BundledArtifactKind = 'archive' | 'checksum' | 'receipt' | 'notes' | 'screenshot';

export type BundleCliMode = 'bundle' | 'verify';

export interface BundleCliOptions {
  readonly mode: BundleCliMode;
  readonly verifyBundleDir: string | null;
  readonly receiptPath: string | null;
  readonly outDir: string | null;
  readonly sourceBundleDir: string | null;
  readonly screenshotsDir: string | null;
  readonly requireFull: boolean;
  readonly requireSmoke: boolean;
  readonly requireScreenshots: boolean;
  readonly force: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

export interface BundleReleaseOptions {
  readonly receiptPath: string;
  readonly outDir: string;
  readonly sourceBundleDir?: string | null;
  readonly screenshotsDir?: string | null;
  readonly requireFull?: boolean;
  readonly requireSmoke?: boolean;
  readonly requireScreenshots?: boolean;
  readonly force?: boolean;
  readonly repoRoot?: string;
  readonly maxReceiptBytes?: number;
  readonly maxArchiveUncompressedBytes?: number;
  readonly preVerifiedArchive?: PreVerifiedArchiveHint;
}

export interface BundledArtifactRecord {
  readonly kind: BundledArtifactKind;
  readonly relativePath: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface Sha256SumsEntry {
  readonly sha256: string;
  readonly relativePath: string;
}

export interface VerifySha256SumsOptions {
  readonly manifestFilename?: string;
  readonly maxManifestBytes?: number;
  readonly maxFileBytes?: number;
}

export interface Sha256SumsVerifyResult {
  readonly ok: boolean;
  readonly bundleDir: string;
  readonly manifestPath: string;
  readonly entries: readonly Sha256SumsEntry[];
  readonly verifiedFileCount: number;
  readonly errors: readonly string[];
}

export interface ReleaseNotesBudgetMetric {
  readonly headDecimalKb: number;
  readonly limitDecimalKb: number;
  readonly headroomDecimalKb: number;
  readonly utilizationPct: number | null;
  readonly overBudget: boolean;
}

export interface ReleaseNotesBudgetHeadroomSummary {
  readonly jsRaw: ReleaseNotesBudgetMetric;
  readonly jsGzip: ReleaseNotesBudgetMetric;
  readonly cssRaw: ReleaseNotesBudgetMetric;
  readonly cssGzip: ReleaseNotesBudgetMetric;
}

export type ReleaseNotesChunkDiffStatus =
  | 'added'
  | 'removed'
  | 'regressed'
  | 'improved'
  | 'unchanged';

export interface ReleaseNotesChunkDiffEntry {
  readonly chunkName: string;
  readonly status: ReleaseNotesChunkDiffStatus;
  readonly baseRawKb: number;
  readonly headRawKb: number;
  readonly deltaRawKb: number;
  readonly deltaGzipKb: number;
  readonly rawHeadroomKb: number;
  readonly gzipHeadroomKb: number;
  readonly overBudget: boolean;
}

export interface ReleaseNotesGateCheck {
  readonly id: string;
  readonly ok: boolean;
  readonly message: string;
}

export interface ReleaseNotesDiffSummary {
  readonly basePackageName: string | null;
  readonly basePackageVersion: string | null;
  readonly baseAggregateSha256: string | null;
  readonly headAggregateSha256: string;
  readonly jsRawBaseKb: number | null;
  readonly jsRawHeadKb: number | null;
  readonly jsRawDeltaKb: number | null;
  readonly jsGzipBaseKb: number | null;
  readonly jsGzipHeadKb: number | null;
  readonly jsGzipDeltaKb: number | null;
  readonly addedChunks: number | null;
  readonly removedChunks: number | null;
  readonly regressedChunks: number | null;
  readonly improvedChunks: number | null;
  readonly unchangedChunks: number | null;
  readonly overBudgetChunks?: number | null;
  readonly totalRawBaseKb?: number | null;
  readonly totalRawHeadKb?: number | null;
  readonly totalRawDeltaKb?: number | null;
  readonly totalGzipBaseKb?: number | null;
  readonly totalGzipHeadKb?: number | null;
  readonly totalGzipDeltaKb?: number | null;
  readonly cssRawBaseKb?: number | null;
  readonly cssRawHeadKb?: number | null;
  readonly cssRawDeltaKb?: number | null;
  readonly cssGzipBaseKb?: number | null;
  readonly cssGzipHeadKb?: number | null;
  readonly cssGzipDeltaKb?: number | null;
  readonly budgets?: ReleaseNotesBudgetHeadroomSummary | null;
  readonly chunkDiffs?: readonly ReleaseNotesChunkDiffEntry[] | null;
  readonly truncatedChunkDiffCount?: number | null;
  readonly gates?: readonly ReleaseNotesGateCheck[] | null;
}

export interface ReleaseNotesScreenshotEntry {
  readonly kind: ScreenshotKind;
  readonly relativePath: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
}

export interface ReleaseNotesSmokeSummary {
  readonly ok: boolean;
  readonly rootPreviewOk: boolean | null;
  readonly subpathOk: boolean | null;
  readonly devParityStatus: 'PASS' | 'FAIL' | 'SKIPPED' | null;
  readonly screenshots: readonly ReleaseNotesScreenshotEntry[];
}

export interface ReleaseNotesInput {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly mode: 'fast' | 'full';
  readonly aggregateSha256: string;
  readonly archiveSha256: string;
  readonly archiveFilename: string;
  readonly sha256Filename: string;
  readonly archiveBytes: number;
  readonly archiveFileCount: number;
  readonly budgetsOk: boolean;
  readonly diff?: ReleaseNotesDiffSummary | null;
  readonly smoke?: ReleaseNotesSmokeSummary | null;
}

export interface ReleaseBundleReport {
  readonly ok: boolean;
  readonly outDir: string;
  readonly sourceReceiptPath: string;
  readonly receiptPath: string;
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly releaseNotesPath: string;
  readonly sha256SumsPath: string;
  readonly screensDir: string | null;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly receiptMode: 'fast' | 'full';
  readonly archiveSha256: string;
  readonly aggregateSha256: string;
  readonly archiveBytes: number;
  readonly archiveFileCount: number;
  readonly budgetsOk: boolean;
  readonly smokeIncluded: boolean;
  readonly screenshotCount: number;
  readonly sha256SumsSha256: string;
  readonly artifacts: readonly BundledArtifactRecord[];
  readonly sourceVerification: ReleaseReceiptVerifyReport;
  readonly stagedVerification: ReleaseReceiptVerifyReport;
  readonly manifestVerification: Sha256SumsVerifyResult;
  readonly durationMs: number;
  readonly errors: readonly string[];
}

export interface VerifyReleaseBundleOptions {
  readonly bundleDir: string;
  readonly requireFull?: boolean;
  readonly requireSmoke?: boolean;
  readonly requireScreenshots?: boolean;
  readonly maxManifestBytes?: number;
  readonly maxFileBytes?: number;
  readonly maxReceiptBytes?: number;
  readonly maxArchiveUncompressedBytes?: number;
}

export interface ReleaseBundleVerifyReport {
  readonly ok: boolean;
  readonly bundleDir: string;
  readonly receiptPath: string;
  readonly manifestPath: string;
  readonly releaseNotesPath: string;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly receiptMode: 'fast' | 'full' | null;
  readonly archiveSha256: string | null;
  readonly aggregateSha256: string | null;
  readonly sha256SumsSha256: string | null;
  readonly verifiedFileCount: number;
  readonly screenshotCount: number;
  readonly manifestVerification: Sha256SumsVerifyResult | null;
  readonly receiptVerification: ReleaseReceiptVerifyReport | null;
  readonly durationMs: number;
  readonly errors: readonly string[];
}

interface InternalSha256SumsVerifyResult {
  readonly result: Sha256SumsVerifyResult;
  readonly manifestSha256: string | null;
  readonly verifiedBytesByPath: ReadonlyMap<string, number>;
  readonly actualBytesByPath: ReadonlyMap<string, number>;
  readonly diskDirs: readonly string[];
}

interface SafeReadFileSuccess {
  readonly ok: true;
  readonly canonicalPath: string;
  readonly buffer: Buffer;
  readonly bytes: number;
  readonly sha256: string;
}

interface SafeReadFileFailure {
  readonly ok: false;
  readonly error: string;
}

type SafeReadFileResult = SafeReadFileSuccess | SafeReadFileFailure;

interface VerifiedScreenshotPayload {
  readonly record: VerifiedScreenshotRecord;
  readonly relativePath: string;
  readonly buffer: Buffer;
  readonly bytes: number;
  readonly sha256: string;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function roundMs(ms: number): number {
  return normalizeZero(Math.round(ms * 100) / 100);
}

function formatUnknownError(err: unknown): string {
  return formatSafeUnknownError(err);
}

function hasOwn(obj: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isCleanNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !CONTROL_CHARS_RE.test(value);
}

function isLowerSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function roundKb(kb: number): number {
  if (!Number.isFinite(kb)) {
    return 0;
  }
  const scaled = kb * 100;
  return Number.isFinite(scaled) ? normalizeZero(Math.round(scaled) / 100) : normalizeZero(kb);
}

function formatKbBare(kb: number): string {
  return formatFiniteFixedNoNegZero(kb, 2);
}

function formatSignedKb(deltaKb: number): string {
  const fixed = formatFiniteFixedNoNegZero(deltaKb, 2);
  if (fixed === 'n/a') {
    return 'n/a';
  }
  const sign = deltaKb > 0 && !/^0(?:\.0+)?$/.test(fixed) ? '+' : '';
  return `${sign}${fixed} kB`;
}

const MD_TABLE_CONTROL_BIDI_RE =
  /[\x00-\x1f\x7f\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

function sanitizeMarkdownInline(value: string): string {
  return value.replace(MD_TABLE_CONTROL_BIDI_RE, ' ').replace(/`/g, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeMarkdownInlineOrNa(value: string): string {
  const cleaned = sanitizeMarkdownInline(value);
  return cleaned.length > 0 ? cleaned : 'n/a';
}

function stripMarkdownTableControls(value: string): string {
  return value.replace(MD_TABLE_CONTROL_BIDI_RE, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeMarkdownTableText(value: string): string {
  const escaped = stripMarkdownTableControls(value)
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
  return escaped.length === 0 ? '-' : escaped;
}

function sanitizeMarkdownTableCode(value: string): string {
  const cleaned = stripMarkdownTableControls(value)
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

const VALID_CHUNK_DIFF_STATUSES: ReadonlySet<string> = new Set([
  'added',
  'removed',
  'regressed',
  'improved',
  'unchanged',
]);

function formatSignedKbBare(deltaKb: number): string {
  const fixed = formatFiniteFixedNoNegZero(deltaKb, 2);
  if (fixed === 'n/a') {
    return fixed;
  }
  const sign = deltaKb > 0 && !/^0(?:\.0+)?$/.test(fixed) ? '+' : '';
  return `${sign}${fixed}`;
}

function formatUtilPct(pct: number | null): string {
  const fixed = formatFiniteFixedNoNegZero(pct, 2);
  return fixed === 'n/a' ? fixed : `${fixed}%`;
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

function isSameOrSubpath(parent: string, candidate: string): boolean {
  const normParent = normalizePathForCompare(parent);
  const normCandidate = normalizePathForCompare(candidate);
  if (normParent === normCandidate) {
    return true;
  }
  const prefix = normParent.endsWith(path.sep) ? normParent : `${normParent}${path.sep}`;
  return normCandidate.startsWith(prefix);
}

function pathsOverlap(a: string, b: string): boolean {
  return isSameOrSubpath(a, b) || isSameOrSubpath(b, a);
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
    return resolveStrictRealpath(resolved);
  } catch {
    return resolved;
  }
}

let cachedBaseTrustedAncestorRoots: readonly string[] | null = null;

function getBaseTrustedAncestorRoots(): readonly string[] {
  if (cachedBaseTrustedAncestorRoots !== null) {
    return cachedBaseTrustedAncestorRoots;
  }
  const rawRoots: readonly string[] =
    process.platform === 'darwin'
      ? [os.tmpdir(), REPO_ROOT, '/tmp', '/var/tmp']
      : [os.tmpdir(), REPO_ROOT];
  const out: string[] = [];
  for (const r of rawRoots) {
    const resolved = path.resolve(r);
    if (!out.some((existing) => pathsEqual(existing, resolved))) {
      out.push(resolved);
    }
    const real = safeRealpath(resolved);
    if (!out.some((existing) => pathsEqual(existing, real))) {
      out.push(real);
    }
  }
  cachedBaseTrustedAncestorRoots = out;
  return out;
}

function getTrustedAncestorRoots(
  extraRoot?: string,
  extraRootIsCanonical: boolean = false,
): readonly string[] {
  const baseRoots = getBaseTrustedAncestorRoots();
  if (extraRoot === undefined) {
    return baseRoots;
  }
  const out: string[] = [...baseRoots];
  const resolved = extraRootIsCanonical ? extraRoot : path.resolve(extraRoot);
  if (!out.some((existing) => pathsEqual(existing, resolved))) {
    out.push(resolved);
  }
  if (!extraRootIsCanonical) {
    const real = safeRealpath(resolved);
    if (!out.some((existing) => pathsEqual(existing, real))) {
      out.push(real);
    }
  }
  return out;
}

function findForbiddenSymlinkAncestor(
  targetPath: string,
  extraTrustedRoot?: string,
  extraTrustedRootIsCanonical: boolean = false,
):
  | { readonly kind: 'ok' }
  | { readonly kind: 'symlink'; readonly ancestor: string }
  | { readonly kind: 'error'; readonly ancestor: string; readonly message: string } {
  const resolvedTarget = path.resolve(targetPath);
  const trustedRoots = getTrustedAncestorRoots(extraTrustedRoot, extraTrustedRootIsCanonical);
  const containingTrustedRoots = trustedRoots.filter((root) =>
    isSameOrSubpath(root, resolvedTarget),
  );

  // Collect strictly ancestor directories bottom-up as pure strings (zero fs I/O),
  // stopping at any containing trusted root or filesystem root, then walk strictly top-down
  // so no descendant behind a forbidden symlink/junction ancestor is ever lstatSync'd.
  const ancestorsToCheck: string[] = [];
  let cursor = path.dirname(resolvedTarget);
  while (!pathsEqual(cursor, resolvedTarget)) {
    if (containingTrustedRoots.some((root) => isSameOrSubpath(cursor, root))) {
      break;
    }
    const parent = path.dirname(cursor);
    if (pathsEqual(parent, cursor)) {
      break;
    }
    ancestorsToCheck.push(cursor);
    cursor = parent;
  }
  ancestorsToCheck.reverse();

  for (const ancestor of ancestorsToCheck) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(ancestor);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { kind: 'ok' };
      }
      return { kind: 'error', ancestor, message: formatUnknownError(err) };
    }

    if (stat.isSymbolicLink()) {
      return { kind: 'symlink', ancestor };
    }
    if (!stat.isDirectory()) {
      return { kind: 'ok' };
    }
  }
  return { kind: 'ok' };
}

function validateWindowsPathSegments(
  rawOrResolved: string,
  displayLabel: string,
  contextLabel: string,
): string | null {
  if (process.platform !== 'win32') {
    return null;
  }
  if (/^[/\\]{2}/.test(rawOrResolved)) {
    return `Refusing ${contextLabel} "${displayLabel}": Windows device, NT, extended-length, and UNC network path prefixes are forbidden.`;
  }
  if (/^[A-Za-z]:(?![/\\])/.test(rawOrResolved)) {
    return `Refusing ${contextLabel} "${displayLabel}": Windows drive-relative paths are forbidden.`;
  }
  const parsed = path.parse(rawOrResolved);
  const remainder = rawOrResolved.slice(parsed.root.length);
  const rawSegments = remainder.split(/[/\\]+/).filter((seg) => seg.length > 0);
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..') {
      continue;
    }
    if (seg.trim().length === 0) {
      return `Refusing ${contextLabel} "${displayLabel}": whitespace-only path segment is forbidden on Windows.`;
    }
    if (/[.\s]$/.test(seg)) {
      return `Refusing ${contextLabel} "${displayLabel}": path segment "${seg}" ending with a dot or whitespace is forbidden on Windows.`;
    }
    if (seg.includes(':')) {
      return `Refusing ${contextLabel} "${displayLabel}": colon/NTFS stream in segment "${seg}" is forbidden on Windows.`;
    }
    if (/[<>"|?*]/.test(seg)) {
      return `Refusing ${contextLabel} "${displayLabel}": illegal Windows character in segment "${seg}" is forbidden.`;
    }
    if (WINDOWS_RESERVED_BASENAME_RE.test(seg)) {
      return `Refusing ${contextLabel} "${displayLabel}": Windows reserved device name "${seg}" is forbidden.`;
    }
  }
  return null;
}

function assertValidWindowsPath(rawOrResolved: string, displayLabel: string, label: string): void {
  const err = validateWindowsPathSegments(rawOrResolved, displayLabel, label);
  if (err !== null) {
    throw new Error(err);
  }
}

function isCleanFilenameWithExt(basename: string, extLower: string): boolean {
  return (
    basename.toLowerCase().endsWith(extLower) &&
    basename.length > extLower.length &&
    basename.trim() === basename &&
    !basename.endsWith('.') &&
    !INVALID_FILENAME_CHARS_RE.test(basename) &&
    !WINDOWS_RESERVED_BASENAME_RE.test(basename)
  );
}

function isCleanPortableSegment(seg: unknown): seg is string {
  return (
    typeof seg === 'string' &&
    seg.length > 0 &&
    seg !== '.' &&
    seg !== '..' &&
    seg.trim() === seg &&
    !seg.endsWith('.') &&
    !INVALID_FILENAME_CHARS_RE.test(seg) &&
    !WINDOWS_RESERVED_BASENAME_RE.test(seg)
  );
}

function validatePortableRelativePosixPath(relPath: string): string | null {
  if (relPath.length === 0 || CONTROL_CHARS_RE.test(relPath) || relPath.includes('\\')) {
    return 'must be a non-empty POSIX relative path without backslashes or control characters';
  }
  if (relPath.startsWith('/') || relPath.endsWith('/')) {
    return 'must not begin or end with "/"';
  }
  if (/^[A-Za-z]:/.test(relPath)) {
    return 'must not contain a Windows drive prefix';
  }
  const segments = relPath.split('/');
  if (segments.length > 32) {
    return 'exceeds maximum nested path depth (32 segments)';
  }
  for (const seg of segments) {
    if (!isCleanPortableSegment(seg)) {
      return `contains invalid or reserved path segment "${seg}"`;
    }
  }
  return null;
}

function joinPosixRelativePath(baseDir: string, relPosixPath: string): string {
  const segments = relPosixPath.split('/');
  let acc = baseDir;
  for (const seg of segments) {
    acc = path.join(acc, seg);
  }
  return acc;
}

function assertRawFileNotDirPath(raw: string, label: string): void {
  const trimmed = raw.trim();
  if (raw.endsWith('/') || raw.endsWith('\\') || /(?:^|[/\\])\.\.?$/.test(trimmed)) {
    throw new Error(`Invalid ${label} "${raw}": must target a ".json" file, not a directory.`);
  }
}

function validateCliPathValue(raw: string, flag: string): string {
  if (CONTROL_CHARS_RE.test(raw)) {
    throw new Error('CLI arguments must not contain NUL or ASCII control characters.');
  }
  if (raw.trim().length === 0 || raw.trimStart().startsWith('-')) {
    throw new Error(`Option ${flag} requires a non-empty valid path.`);
  }
  return raw;
}

function validateRegularDirectory(
  rawDir: string,
  label: string,
  extraTrustedRoot?: string,
): { readonly ok: true; readonly canonicalDir: string } | { readonly ok: false; readonly error: string } {
  if (!isCleanNonEmptyString(rawDir)) {
    return { ok: false, error: `${label} must be a non-empty valid directory path.` };
  }
  const rawWinErr = validateWindowsPathSegments(rawDir, rawDir, label);
  if (rawWinErr !== null) {
    return { ok: false, error: rawWinErr };
  }
  const resolved = path.resolve(rawDir);
  const resolvedWinErr = validateWindowsPathSegments(resolved, rawDir, label);
  if (resolvedWinErr !== null) {
    return { ok: false, error: resolvedWinErr };
  }

  const ancestorCheck = findForbiddenSymlinkAncestor(resolved, extraTrustedRoot);
  if (ancestorCheck.kind === 'symlink') {
    return {
      ok: false,
      error: `${label} "${resolved}" traverses forbidden symbolic link/junction ancestor "${ancestorCheck.ancestor}".`,
    };
  }
  if (ancestorCheck.kind === 'error') {
    return {
      ok: false,
      error: `${label} "${resolved}" failed ancestor inspection at "${ancestorCheck.ancestor}": ${ancestorCheck.message}`,
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err: unknown) {
    return { ok: false, error: `${label} "${resolved}" cannot be inspected: ${formatUnknownError(err)}` };
  }

  if (stat.isSymbolicLink()) {
    return { ok: false, error: `${label} "${resolved}" must not be a symbolic link or junction.` };
  }
  if (!stat.isDirectory()) {
    return { ok: false, error: `${label} "${resolved}" must be a regular directory.` };
  }

  let canonicalDir: string;
  try {
    canonicalDir = resolveStrictRealpath(resolved);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Failed to resolve canonical path for ${label} "${resolved}": ${formatUnknownError(err)}`,
    };
  }

  const canonicalWinErr = validateWindowsPathSegments(canonicalDir, rawDir, label);
  if (canonicalWinErr !== null) {
    return { ok: false, error: canonicalWinErr };
  }

  return { ok: true, canonicalDir };
}

function readRegularFileSafe(params: {
  readonly filePath: string;
  readonly label: string;
  readonly expectedParentCanonicalDir: string | null;
  readonly minBytes: number;
  readonly maxBytes: number;
  readonly extraTrustedRoot?: string;
  readonly extraTrustedRootIsCanonical?: boolean;
}): SafeReadFileResult {
  const {
    filePath,
    label,
    expectedParentCanonicalDir,
    minBytes,
    maxBytes,
    extraTrustedRoot,
    extraTrustedRootIsCanonical,
  } = params;

  const rawWinErr = validateWindowsPathSegments(filePath, filePath, label);
  if (rawWinErr !== null) {
    return { ok: false, error: rawWinErr };
  }
  const resolved = path.resolve(filePath);
  const resolvedWinErr = validateWindowsPathSegments(resolved, filePath, label);
  if (resolvedWinErr !== null) {
    return { ok: false, error: resolvedWinErr };
  }

  const ancestorCheck = findForbiddenSymlinkAncestor(
    resolved,
    extraTrustedRoot,
    extraTrustedRootIsCanonical === true,
  );
  if (ancestorCheck.kind === 'symlink') {
    return {
      ok: false,
      error: `${label} "${resolved}" traverses forbidden symbolic link/junction ancestor "${ancestorCheck.ancestor}".`,
    };
  }
  if (ancestorCheck.kind === 'error') {
    return {
      ok: false,
      error: `${label} "${resolved}" failed ancestor inspection at "${ancestorCheck.ancestor}": ${ancestorCheck.message}`,
    };
  }

  let bigStat: fs.BigIntStats;
  try {
    bigStat = fs.lstatSync(resolved, { bigint: true });
  } catch (err: unknown) {
    return { ok: false, error: `${label} "${resolved}" cannot be inspected: ${formatUnknownError(err)}` };
  }

  if (bigStat.isSymbolicLink()) {
    return { ok: false, error: `${label} "${resolved}" must not be a symbolic link.` };
  }
  if (!bigStat.isFile()) {
    return { ok: false, error: `${label} "${resolved}" must be a regular file.` };
  }

  let canonicalPath: string;
  try {
    canonicalPath = resolveStrictRealpath(resolved);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Failed to resolve canonical path for ${label} "${resolved}": ${formatUnknownError(err)}`,
    };
  }

  if (
    expectedParentCanonicalDir !== null &&
    !isStrictSubpath(expectedParentCanonicalDir, canonicalPath)
  ) {
    return {
      ok: false,
      error: `${label} "${resolved}" escapes expected directory "${expectedParentCanonicalDir}".`,
    };
  }

  const preSize = Number(bigStat.size);
  if (!Number.isSafeInteger(preSize) || preSize < minBytes || preSize > maxBytes) {
    return {
      ok: false,
      error: `${label} "${canonicalPath}" size (${bigStat.size.toString()} B) is outside allowed bounds (${minBytes}..${maxBytes} B).`,
    };
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(canonicalPath, OPEN_READONLY_NOFOLLOW);
    const fdStat = fs.fstatSync(fd, { bigint: true });
    if (!fdStat.isFile()) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" is no longer a regular file.`,
      };
    }
    if (
      bigStat.ino !== 0n &&
      fdStat.ino !== 0n &&
      (fdStat.dev !== bigStat.dev || fdStat.ino !== bigStat.ino)
    ) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" was replaced on disk between inspection and open.`,
      };
    }
    const fdSize = Number(fdStat.size);
    if (!Number.isSafeInteger(fdSize) || fdSize < minBytes || fdSize > maxBytes) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" size (${fdStat.size.toString()} B) is outside allowed bounds (${minBytes}..${maxBytes} B).`,
      };
    }

    const readBuf = Buffer.allocUnsafe(fdSize + 1);
    let totalRead = 0;
    while (totalRead < readBuf.byteLength) {
      const chunkRead = fs.readSync(
        fd,
        readBuf,
        totalRead,
        readBuf.byteLength - totalRead,
        totalRead,
      );
      if (chunkRead === 0) {
        break;
      }
      totalRead += chunkRead;
    }

    if (totalRead > maxBytes) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" grew past maximum allowed size (${maxBytes} B) during read.`,
      };
    }
    if (totalRead !== fdSize) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" size changed during read (expected ${fdSize} B, read ${totalRead} B).`,
      };
    }

    const buffer = readBuf.subarray(0, totalRead);
    return {
      ok: true,
      canonicalPath,
      buffer,
      bytes: totalRead,
      sha256: sha256Hex(buffer),
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Failed to read ${label} "${canonicalPath}": ${formatUnknownError(err)}`,
    };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort close.
      }
    }
  }
}

const STREAM_HASH_CHUNK_BYTES = 64 * 1024;

function hashRegularFileSafe(params: {
  readonly filePath: string;
  readonly label: string;
  readonly expectedParentCanonicalDir: string | null;
  readonly minBytes: number;
  readonly maxBytes: number;
  readonly extraTrustedRoot?: string;
  readonly extraTrustedRootIsCanonical?: boolean;
}):
  | {
      readonly ok: true;
      readonly canonicalPath: string;
      readonly bytes: number;
      readonly sha256: string;
    }
  | { readonly ok: false; readonly error: string } {
  const {
    filePath,
    label,
    expectedParentCanonicalDir,
    minBytes,
    maxBytes,
    extraTrustedRoot,
    extraTrustedRootIsCanonical,
  } = params;

  if (!isCleanNonEmptyString(filePath)) {
    return { ok: false, error: `${label} path must be a non-empty valid file path.` };
  }
  const rawWinErr = validateWindowsPathSegments(filePath, filePath, label);
  if (rawWinErr !== null) {
    return { ok: false, error: rawWinErr };
  }
  const resolved = path.resolve(filePath);
  const resolvedWinErr = validateWindowsPathSegments(resolved, filePath, label);
  if (resolvedWinErr !== null) {
    return { ok: false, error: resolvedWinErr };
  }

  const ancestorCheck = findForbiddenSymlinkAncestor(
    resolved,
    extraTrustedRoot,
    extraTrustedRootIsCanonical === true,
  );
  if (ancestorCheck.kind === 'symlink') {
    return {
      ok: false,
      error: `${label} "${resolved}" traverses forbidden symbolic link/junction ancestor "${ancestorCheck.ancestor}".`,
    };
  }
  if (ancestorCheck.kind === 'error') {
    return {
      ok: false,
      error: `${label} "${resolved}" failed ancestor inspection at "${ancestorCheck.ancestor}": ${ancestorCheck.message}`,
    };
  }

  let bigStat: fs.BigIntStats;
  try {
    bigStat = fs.lstatSync(resolved, { bigint: true });
  } catch (err: unknown) {
    return { ok: false, error: `${label} "${resolved}" cannot be inspected: ${formatUnknownError(err)}` };
  }

  if (bigStat.isSymbolicLink()) {
    return { ok: false, error: `${label} "${resolved}" must not be a symbolic link.` };
  }
  if (!bigStat.isFile()) {
    return { ok: false, error: `${label} "${resolved}" must be a regular file.` };
  }

  let canonicalPath: string;
  try {
    canonicalPath = resolveStrictRealpath(resolved);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Failed to resolve canonical path for ${label} "${resolved}": ${formatUnknownError(err)}`,
    };
  }

  if (
    expectedParentCanonicalDir !== null &&
    !isStrictSubpath(expectedParentCanonicalDir, canonicalPath)
  ) {
    return {
      ok: false,
      error: `${label} "${resolved}" escapes expected directory "${expectedParentCanonicalDir}".`,
    };
  }

  const preSize = Number(bigStat.size);
  if (!Number.isSafeInteger(preSize) || preSize < minBytes || preSize > maxBytes) {
    return {
      ok: false,
      error: `${label} "${canonicalPath}" size (${bigStat.size.toString()} B) is outside allowed bounds (${minBytes}..${maxBytes} B).`,
    };
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(canonicalPath, OPEN_READONLY_NOFOLLOW);
    const fdStat = fs.fstatSync(fd, { bigint: true });
    if (!fdStat.isFile()) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" is no longer a regular file.`,
      };
    }
    if (
      bigStat.ino !== 0n &&
      fdStat.ino !== 0n &&
      (fdStat.dev !== bigStat.dev || fdStat.ino !== bigStat.ino)
    ) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" was replaced on disk between inspection and open.`,
      };
    }
    const fdSize = Number(fdStat.size);
    if (!Number.isSafeInteger(fdSize) || fdSize < minBytes || fdSize > maxBytes) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" size (${fdStat.size.toString()} B) is outside allowed bounds (${minBytes}..${maxBytes} B).`,
      };
    }

    const chunkBuf = Buffer.allocUnsafe(STREAM_HASH_CHUNK_BYTES);
    const hasher = crypto.createHash('sha256');
    let totalRead = 0;
    for (;;) {
      const remainingAllowance = maxBytes - totalRead + 1;
      const toRead = Math.min(STREAM_HASH_CHUNK_BYTES, remainingAllowance);
      const n = fs.readSync(fd, chunkBuf, 0, toRead, totalRead);
      if (n === 0) {
        break;
      }
      totalRead += n;
      if (totalRead > maxBytes) {
        return {
          ok: false,
          error: `${label} "${canonicalPath}" grew past maximum allowed size (${maxBytes} B) during read.`,
        };
      }
      hasher.update(chunkBuf.subarray(0, n));
    }
    if (totalRead !== fdSize) {
      return {
        ok: false,
        error: `${label} "${canonicalPath}" size changed during read (expected ${fdSize} B, read ${totalRead} B).`,
      };
    }
    return {
      ok: true,
      canonicalPath,
      bytes: totalRead,
      sha256: hasher.digest('hex'),
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Failed to read ${label} "${canonicalPath}": ${formatUnknownError(err)}`,
    };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Best-effort close.
      }
    }
  }
}

function resolveSafeBundleCwd(rawCwd: unknown): string {
  if (!isCleanNonEmptyString(rawCwd)) {
    throw new Error(
      `Invalid cwd "${formatUntrustedValue(rawCwd)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertValidWindowsPath(rawCwd, rawCwd, 'cwd');
  const resolved = path.resolve(rawCwd);
  assertValidWindowsPath(resolved, rawCwd, 'cwd');
  return resolved;
}

export function parseBundleCliArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
): BundleCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedCwd = resolveSafeBundleCwd(cwd);
  const resolveCheckedCliPath = (raw: string, flag: string): string => {
    assertValidWindowsPath(raw, raw, flag);
    const resolved = path.resolve(resolvedCwd, raw);
    assertValidWindowsPath(resolved, raw, flag);
    return resolved;
  };

  let verifyBundleDir: string | null = null;
  let sawVerify = false;
  let receiptFromFlag: string | null = null;
  let sawReceiptFlag = false;
  let outDir: string | null = null;
  let sawOutDir = false;
  let sourceBundleDir: string | null = null;
  let sawSourceBundleDir = false;
  let screenshotsDir: string | null = null;
  let sawScreenshotsDir = false;
  let requireFull = false;
  let sawRequireFull = false;
  let requireSmoke = false;
  let sawRequireSmoke = false;
  let requireScreenshots = false;
  let sawRequireScreenshots = false;
  let force = false;
  let sawForce = false;
  let json = false;
  let sawJson = false;
  let help = false;
  let sawHelp = false;

  const positionals: string[] = [];

  const consumePathArg = (
    flag: string,
    idx: number,
  ): { readonly raw: string; readonly nextIdx: number } => {
    const next = validatedArgv[idx + 1];
    if (next !== undefined && CONTROL_CHARS_RE.test(next)) {
      throw new Error('CLI arguments must not contain NUL or ASCII control characters.');
    }
    if (next === undefined || next.trim().length === 0 || next.trimStart().startsWith('-')) {
      throw new Error(`Option ${flag} requires a non-empty valid path.`);
    }
    return { raw: next, nextIdx: idx + 1 };
  };

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (CONTROL_CHARS_RE.test(arg)) {
      throw new Error('CLI arguments must not contain NUL or ASCII control characters.');
    }

    if (arg === '-h' || arg === '--help') {
      if (sawHelp) {
        throw new Error('Duplicate --help/-h option.');
      }
      help = true;
      sawHelp = true;
    } else if (arg === '--json') {
      if (sawJson) {
        throw new Error('Duplicate --json option.');
      }
      json = true;
      sawJson = true;
    } else if (arg === '--verify') {
      if (sawVerify) {
        throw new Error('Duplicate --verify option.');
      }
      const { raw, nextIdx } = consumePathArg('--verify', i);
      verifyBundleDir = resolveCheckedCliPath(raw, '--verify');
      sawVerify = true;
      i = nextIdx;
    } else if (arg.startsWith('--verify=')) {
      if (sawVerify) {
        throw new Error('Duplicate --verify option.');
      }
      const raw = validateCliPathValue(arg.slice('--verify='.length), '--verify');
      verifyBundleDir = resolveCheckedCliPath(raw, '--verify');
      sawVerify = true;
    } else if (arg === '--force') {
      if (sawForce) {
        throw new Error('Duplicate --force option.');
      }
      force = true;
      sawForce = true;
    } else if (arg === '--require-full') {
      if (sawRequireFull) {
        throw new Error('Duplicate --require-full option.');
      }
      requireFull = true;
      sawRequireFull = true;
    } else if (arg === '--require-smoke') {
      if (sawRequireSmoke) {
        throw new Error('Duplicate --require-smoke option.');
      }
      requireSmoke = true;
      sawRequireSmoke = true;
    } else if (arg === '--require-screenshots') {
      if (sawRequireScreenshots) {
        throw new Error('Duplicate --require-screenshots option.');
      }
      requireScreenshots = true;
      sawRequireScreenshots = true;
    } else if (arg === '--receipt') {
      if (sawReceiptFlag) {
        throw new Error('Duplicate --receipt option.');
      }
      const { raw, nextIdx } = consumePathArg('--receipt', i);
      assertRawFileNotDirPath(raw, '--receipt path');
      receiptFromFlag = resolveCheckedCliPath(raw, '--receipt');
      sawReceiptFlag = true;
      i = nextIdx;
    } else if (arg.startsWith('--receipt=')) {
      if (sawReceiptFlag) {
        throw new Error('Duplicate --receipt option.');
      }
      const raw = validateCliPathValue(arg.slice('--receipt='.length), '--receipt');
      assertRawFileNotDirPath(raw, '--receipt path');
      receiptFromFlag = resolveCheckedCliPath(raw, '--receipt');
      sawReceiptFlag = true;
    } else if (arg === '--out-dir') {
      if (sawOutDir) {
        throw new Error('Duplicate --out-dir option.');
      }
      const { raw, nextIdx } = consumePathArg('--out-dir', i);
      outDir = resolveCheckedCliPath(raw, '--out-dir');
      sawOutDir = true;
      i = nextIdx;
    } else if (arg.startsWith('--out-dir=')) {
      if (sawOutDir) {
        throw new Error('Duplicate --out-dir option.');
      }
      const raw = validateCliPathValue(arg.slice('--out-dir='.length), '--out-dir');
      outDir = resolveCheckedCliPath(raw, '--out-dir');
      sawOutDir = true;
    } else if (arg === '--source-bundle-dir') {
      if (sawSourceBundleDir) {
        throw new Error('Duplicate --source-bundle-dir option.');
      }
      const { raw, nextIdx } = consumePathArg('--source-bundle-dir', i);
      sourceBundleDir = resolveCheckedCliPath(raw, '--source-bundle-dir');
      sawSourceBundleDir = true;
      i = nextIdx;
    } else if (arg.startsWith('--source-bundle-dir=')) {
      if (sawSourceBundleDir) {
        throw new Error('Duplicate --source-bundle-dir option.');
      }
      const raw = validateCliPathValue(
        arg.slice('--source-bundle-dir='.length),
        '--source-bundle-dir',
      );
      sourceBundleDir = resolveCheckedCliPath(raw, '--source-bundle-dir');
      sawSourceBundleDir = true;
    } else if (arg === '--screenshots-dir') {
      if (sawScreenshotsDir) {
        throw new Error('Duplicate --screenshots-dir option.');
      }
      const { raw, nextIdx } = consumePathArg('--screenshots-dir', i);
      screenshotsDir = resolveCheckedCliPath(raw, '--screenshots-dir');
      sawScreenshotsDir = true;
      i = nextIdx;
    } else if (arg.startsWith('--screenshots-dir=')) {
      if (sawScreenshotsDir) {
        throw new Error('Duplicate --screenshots-dir option.');
      }
      const raw = validateCliPathValue(
        arg.slice('--screenshots-dir='.length),
        '--screenshots-dir',
      );
      screenshotsDir = resolveCheckedCliPath(raw, '--screenshots-dir');
      sawScreenshotsDir = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      if (arg.trim().length === 0) {
        throw new Error('Positional receipt path must not be empty.');
      }
      positionals.push(arg);
    }
  }

  if (verifyBundleDir !== null) {
    const conflicts: string[] = [];
    if (positionals.length > 0) {
      conflicts.push('positional <receipt.json>');
    }
    if (sawReceiptFlag) {
      conflicts.push('--receipt');
    }
    if (sawOutDir) {
      conflicts.push('--out-dir');
    }
    if (sawSourceBundleDir) {
      conflicts.push('--source-bundle-dir');
    }
    if (sawScreenshotsDir) {
      conflicts.push('--screenshots-dir');
    }
    if (sawForce) {
      conflicts.push('--force');
    }
    if (conflicts.length > 0) {
      throw new Error(`Option --verify cannot be combined with ${conflicts.join(', ')}.`);
    }

    return {
      mode: 'verify',
      verifyBundleDir,
      receiptPath: null,
      outDir: null,
      sourceBundleDir: null,
      screenshotsDir: null,
      requireFull,
      requireSmoke,
      requireScreenshots,
      force: false,
      json,
      help,
    };
  }

  if (positionals.length > 1) {
    throw new Error(`Unexpected extra positional argument: ${positionals[1] ?? ''}`);
  }

  let receiptPath: string | null = receiptFromFlag;
  const rawPos = positionals[0];
  if (rawPos !== undefined) {
    if (receiptFromFlag !== null) {
      throw new Error(
        `Cannot specify both --receipt and positional receipt argument "${rawPos}".`,
      );
    }
    assertRawFileNotDirPath(rawPos, 'positional receipt path');
    receiptPath = resolveCheckedCliPath(rawPos, 'positional receipt path');
  }

  if (!help) {
    if (receiptPath === null) {
      throw new Error(
        'Missing required receipt JSON path (--receipt <file.json> or positional <file.json>), or pass --verify <bundle-dir>.',
      );
    }
    if (outDir === null) {
      throw new Error('Missing required output directory (--out-dir <dir>).');
    }
  }

  return {
    mode: 'bundle',
    verifyBundleDir: null,
    receiptPath,
    outDir,
    sourceBundleDir,
    screenshotsDir,
    requireFull,
    requireSmoke,
    requireScreenshots,
    force,
    json,
    help,
  };
}

export function renderReleaseNotesMarkdown(input: ReleaseNotesInput): string {
  const rawInput: unknown = input;
  if (!isPlainObject(rawInput)) {
    throw new Error(
      `Invalid release notes input "${formatUntrustedValue(rawInput)}" (expected plain object).`,
    );
  }
  const assertNonEmptyStrField = (value: unknown, field: string): string => {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new Error(`Invalid ${field} "${formatUntrustedValue(value)}" (expected non-empty string).`);
    }
    return value;
  };
  const pkgName = sanitizeMarkdownInlineOrNa(
    assertNonEmptyStrField(safeReadProp(rawInput, 'packageName', 'release notes input.packageName'), 'packageName'),
  );
  const pkgVer = sanitizeMarkdownInlineOrNa(
    assertNonEmptyStrField(safeReadProp(rawInput, 'packageVersion', 'release notes input.packageVersion'), 'packageVersion'),
  );
  const rawMode: unknown = safeReadProp(rawInput, 'mode', 'release notes input.mode');
  if (rawMode !== 'fast' && rawMode !== 'full') {
    throw new Error(`Invalid mode "${formatUntrustedValue(rawMode)}" (expected "fast" or "full").`);
  }
  const mode = rawMode;
  const archiveFile = sanitizeMarkdownInlineOrNa(
    assertNonEmptyStrField(
      safeReadProp(rawInput, 'archiveFilename', 'release notes input.archiveFilename'),
      'archiveFilename',
    ),
  );
  const sha256File = sanitizeMarkdownInlineOrNa(
    assertNonEmptyStrField(
      safeReadProp(rawInput, 'sha256Filename', 'release notes input.sha256Filename'),
      'sha256Filename',
    ),
  );
  const aggSha = sanitizeMarkdownInlineOrNa(
    assertNonEmptyStrField(
      safeReadProp(rawInput, 'aggregateSha256', 'release notes input.aggregateSha256'),
      'aggregateSha256',
    ),
  );
  const archSha = sanitizeMarkdownInlineOrNa(
    assertNonEmptyStrField(
      safeReadProp(rawInput, 'archiveSha256', 'release notes input.archiveSha256'),
      'archiveSha256',
    ),
  );
  const rawArchiveBytes: unknown = safeReadProp(
    rawInput,
    'archiveBytes',
    'release notes input.archiveBytes',
  );
  if (
    typeof rawArchiveBytes !== 'number' ||
    !Number.isSafeInteger(rawArchiveBytes) ||
    rawArchiveBytes < 0
  ) {
    throw new Error(
      `Invalid archiveBytes "${formatUntrustedValue(rawArchiveBytes)}" (expected non-negative safe integer).`,
    );
  }
  const archiveBytes = rawArchiveBytes;
  const rawArchiveFileCount: unknown = safeReadProp(
    rawInput,
    'archiveFileCount',
    'release notes input.archiveFileCount',
  );
  if (
    typeof rawArchiveFileCount !== 'number' ||
    !Number.isSafeInteger(rawArchiveFileCount) ||
    rawArchiveFileCount < 0
  ) {
    throw new Error(
      `Invalid archiveFileCount "${formatUntrustedValue(rawArchiveFileCount)}" (expected non-negative safe integer).`,
    );
  }
  const archiveFileCount = rawArchiveFileCount;
  const rawBudgetsOk: unknown = safeReadProp(
    rawInput,
    'budgetsOk',
    'release notes input.budgetsOk',
  );
  if (typeof rawBudgetsOk !== 'boolean') {
    throw new Error(
      `Invalid budgetsOk "${formatUntrustedValue(rawBudgetsOk)}" (expected boolean).`,
    );
  }
  const budgetsOk = rawBudgetsOk;
  const archiveKb = formatKbBare(bytesToDecimalKb(archiveBytes));
  let smoke: ReleaseNotesSmokeSummary | null = null;
  const rawSmoke: unknown = safeReadProp(rawInput, 'smoke', 'release notes input.smoke');
  if (rawSmoke !== undefined && rawSmoke !== null) {
    if (!isPlainObject(rawSmoke)) {
      throw new Error(
        `Invalid smoke summary "${formatUntrustedValue(rawSmoke)}" (expected plain object or null).`,
      );
    }
    const rawSmokeOk = safeReadProp(rawSmoke, 'ok', 'release notes smoke.ok');
    if (typeof rawSmokeOk !== 'boolean') {
      throw new Error(
        `Invalid smoke.ok "${formatUntrustedValue(rawSmokeOk)}" (expected boolean).`,
      );
    }
    const rawRootPreviewOk = safeReadProp(
      rawSmoke,
      'rootPreviewOk',
      'release notes smoke.rootPreviewOk',
    );
    if (rawRootPreviewOk !== null && typeof rawRootPreviewOk !== 'boolean') {
      throw new Error(
        `Invalid smoke.rootPreviewOk "${formatUntrustedValue(rawRootPreviewOk)}" (expected boolean or null).`,
      );
    }
    const rawSubpathOk = safeReadProp(rawSmoke, 'subpathOk', 'release notes smoke.subpathOk');
    if (rawSubpathOk !== null && typeof rawSubpathOk !== 'boolean') {
      throw new Error(
        `Invalid smoke.subpathOk "${formatUntrustedValue(rawSubpathOk)}" (expected boolean or null).`,
      );
    }
    const rawDevParity = safeReadProp(
      rawSmoke,
      'devParityStatus',
      'release notes smoke.devParityStatus',
    );
    if (
      rawDevParity !== null &&
      rawDevParity !== 'PASS' &&
      rawDevParity !== 'FAIL' &&
      rawDevParity !== 'SKIPPED'
    ) {
      throw new Error(
        `Invalid smoke.devParityStatus "${formatUntrustedValue(rawDevParity)}" (expected "PASS", "FAIL", "SKIPPED", or null).`,
      );
    }
    const rawShots = safeReadDenseArray(
      safeReadProp(rawSmoke, 'screenshots', 'smoke.screenshots'),
      'smoke.screenshots',
    );
    const validatedShots: ReleaseNotesScreenshotEntry[] = [];
    for (let i = 0; i < rawShots.length; i += 1) {
      const rawShot: unknown = rawShots[i];
      if (!isPlainObject(rawShot)) {
        throw new Error(
          `Invalid smoke.screenshots[${i}] "${formatUntrustedValue(rawShot)}" (expected plain object).`,
        );
      }
      const sKind = safeReadProp(rawShot, 'kind', `release notes smoke.screenshots[${i}].kind`);
      if (sKind !== 'explore' && sKind !== 'battle' && sKind !== 'final') {
        throw new Error(
          `Invalid smoke.screenshots[${i}].kind "${formatUntrustedValue(sKind)}" (expected "explore", "battle", or "final").`,
        );
      }
      const sRel = assertNonEmptyStrField(
        safeReadProp(rawShot, 'relativePath', `release notes smoke.screenshots[${i}].relativePath`),
        `smoke.screenshots[${i}].relativePath`,
      );
      const sSha = assertNonEmptyStrField(
        safeReadProp(rawShot, 'sha256', `release notes smoke.screenshots[${i}].sha256`),
        `smoke.screenshots[${i}].sha256`,
      );
      const sWidth = safeReadProp(rawShot, 'width', `release notes smoke.screenshots[${i}].width`);
      const sHeight = safeReadProp(rawShot, 'height', `release notes smoke.screenshots[${i}].height`);
      const sBytes = safeReadProp(rawShot, 'bytes', `release notes smoke.screenshots[${i}].bytes`);
      if (typeof sWidth !== 'number' || !Number.isSafeInteger(sWidth) || sWidth <= 0) {
        throw new Error(
          `Invalid smoke.screenshots[${i}].width "${formatUntrustedValue(sWidth)}" (expected positive safe integer).`,
        );
      }
      if (typeof sHeight !== 'number' || !Number.isSafeInteger(sHeight) || sHeight <= 0) {
        throw new Error(
          `Invalid smoke.screenshots[${i}].height "${formatUntrustedValue(sHeight)}" (expected positive safe integer).`,
        );
      }
      if (typeof sBytes !== 'number' || !Number.isSafeInteger(sBytes) || sBytes < 0) {
        throw new Error(
          `Invalid smoke.screenshots[${i}].bytes "${formatUntrustedValue(sBytes)}" (expected non-negative safe integer).`,
        );
      }
      validatedShots.push({
        kind: sKind,
        relativePath: sRel,
        bytes: sBytes,
        width: sWidth,
        height: sHeight,
        sha256: sSha,
      });
    }
    smoke = {
      ok: rawSmokeOk,
      rootPreviewOk: rawRootPreviewOk,
      subpathOk: rawSubpathOk,
      devParityStatus: rawDevParity,
      screenshots: validatedShots,
    };
  }

  let diff: ReleaseNotesDiffSummary | null = null;
  const rawDiff: unknown = safeReadProp(rawInput, 'diff', 'release notes input.diff');
  if (rawDiff !== undefined && rawDiff !== null) {
    if (!isPlainObject(rawDiff)) {
      throw new Error(
        `Invalid diff summary "${formatUntrustedValue(rawDiff)}" (expected plain object or null).`,
      );
    }
    const assertNullableNonEmptyStr = (value: unknown, field: string): string | null => {
      if (value === null) {
        return null;
      }
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error(
          `Invalid diff.${field} "${formatUntrustedValue(value)}" (expected non-empty string or null).`,
        );
      }
      return value;
    };
    const assertNullableFiniteNum = (value: unknown, field: string): number | null => {
      if (value === null) {
        return null;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(
          `Invalid diff.${field} "${formatUntrustedValue(value)}" (expected finite number or null).`,
        );
      }
      return value;
    };
    const assertNullableNonNegInt = (value: unknown, field: string): number | null => {
      if (value === null) {
        return null;
      }
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new Error(
          `Invalid diff.${field} "${formatUntrustedValue(value)}" (expected non-negative safe integer or null).`,
        );
      }
      return value;
    };
    const assertOptionalNullableFiniteNum = (value: unknown, field: string): number | null => {
      if (value === undefined || value === null) {
        return null;
      }
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(
          `Invalid diff.${field} "${formatUntrustedValue(value)}" (expected finite number or null).`,
        );
      }
      return value;
    };
    const assertOptionalNullableNonNegInt = (value: unknown, field: string): number | null => {
      if (value === undefined || value === null) {
        return null;
      }
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new Error(
          `Invalid diff.${field} "${formatUntrustedValue(value)}" (expected non-negative safe integer or null).`,
        );
      }
      return value;
    };
    const validateBudgetMetric = (value: unknown, field: string): ReleaseNotesBudgetMetric => {
      if (!isPlainObject(value)) {
        throw new Error(
          `Invalid diff.${field} "${formatUntrustedValue(value)}" (expected plain object).`,
        );
      }
      const headDecimalKb = assertOptionalNullableFiniteNum(
        safeReadProp(value, 'headDecimalKb', `release notes diff.${field}.headDecimalKb`),
        `${field}.headDecimalKb`,
      );
      const limitDecimalKb = assertOptionalNullableFiniteNum(
        safeReadProp(value, 'limitDecimalKb', `release notes diff.${field}.limitDecimalKb`),
        `${field}.limitDecimalKb`,
      );
      const headroomDecimalKb = assertOptionalNullableFiniteNum(
        safeReadProp(value, 'headroomDecimalKb', `release notes diff.${field}.headroomDecimalKb`),
        `${field}.headroomDecimalKb`,
      );
      if (headDecimalKb === null || limitDecimalKb === null || headroomDecimalKb === null) {
        throw new Error(`Invalid diff.${field} (expected finite numeric budget fields).`);
      }
      const utilizationPct = assertOptionalNullableFiniteNum(
        safeReadProp(value, 'utilizationPct', `release notes diff.${field}.utilizationPct`),
        `${field}.utilizationPct`,
      );
      const rawOverBudget = safeReadProp(
        value,
        'overBudget',
        `release notes diff.${field}.overBudget`,
      );
      if (typeof rawOverBudget !== 'boolean') {
        throw new Error(
          `Invalid diff.${field}.overBudget "${formatUntrustedValue(rawOverBudget)}" (expected boolean).`,
        );
      }
      return {
        headDecimalKb,
        limitDecimalKb,
        headroomDecimalKb,
        utilizationPct,
        overBudget: rawOverBudget,
      };
    };

    let validatedBudgets: ReleaseNotesBudgetHeadroomSummary | null = null;
    const rawBudgets = safeReadProp(rawDiff, 'budgets', 'release notes diff.budgets');
    if (rawBudgets !== undefined && rawBudgets !== null) {
      if (!isPlainObject(rawBudgets)) {
        throw new Error(
          `Invalid diff.budgets "${formatUntrustedValue(rawBudgets)}" (expected plain object or null).`,
        );
      }
      validatedBudgets = {
        jsRaw: validateBudgetMetric(
          safeReadProp(rawBudgets, 'jsRaw', 'release notes diff.budgets.jsRaw'),
          'budgets.jsRaw',
        ),
        jsGzip: validateBudgetMetric(
          safeReadProp(rawBudgets, 'jsGzip', 'release notes diff.budgets.jsGzip'),
          'budgets.jsGzip',
        ),
        cssRaw: validateBudgetMetric(
          safeReadProp(rawBudgets, 'cssRaw', 'release notes diff.budgets.cssRaw'),
          'budgets.cssRaw',
        ),
        cssGzip: validateBudgetMetric(
          safeReadProp(rawBudgets, 'cssGzip', 'release notes diff.budgets.cssGzip'),
          'budgets.cssGzip',
        ),
      };
    }

    let validatedChunkDiffs: readonly ReleaseNotesChunkDiffEntry[] | null = null;
    const rawChunkDiffs = safeReadProp(rawDiff, 'chunkDiffs', 'diff.chunkDiffs');
    if (rawChunkDiffs !== undefined && rawChunkDiffs !== null) {
      const chunkDiffEntries = safeReadDenseArray(rawChunkDiffs, 'diff.chunkDiffs');
      const chunksOut: ReleaseNotesChunkDiffEntry[] = [];
      for (let i = 0; i < chunkDiffEntries.length; i += 1) {
        const entry: unknown = chunkDiffEntries[i];
        if (!isPlainObject(entry)) {
          throw new Error(
            `Invalid diff.chunkDiffs[${i}] "${formatUntrustedValue(entry)}" (expected plain object).`,
          );
        }
        const chunkName = assertNonEmptyStrField(
          safeReadProp(entry, 'chunkName', `release notes diff.chunkDiffs[${i}].chunkName`),
          `diff.chunkDiffs[${i}].chunkName`,
        );
        const status = safeReadProp(entry, 'status', `release notes diff.chunkDiffs[${i}].status`);
        if (typeof status !== 'string' || !VALID_CHUNK_DIFF_STATUSES.has(status)) {
          throw new Error(
            `Invalid diff.chunkDiffs[${i}].status "${formatUntrustedValue(status)}" (expected valid chunk diff status).`,
          );
        }
        const requireFinite = (v: unknown, f: string): number => {
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            throw new Error(`Invalid diff.chunkDiffs[${i}].${f} "${formatUntrustedValue(v)}" (expected finite number).`);
          }
          return v;
        };
        const rawChunkOverBudget = safeReadProp(
          entry,
          'overBudget',
          `release notes diff.chunkDiffs[${i}].overBudget`,
        );
        if (typeof rawChunkOverBudget !== 'boolean') {
          throw new Error(
            `Invalid diff.chunkDiffs[${i}].overBudget "${formatUntrustedValue(rawChunkOverBudget)}" (expected boolean).`,
          );
        }
        chunksOut.push({
          chunkName,
          status: status as ReleaseNotesChunkDiffStatus,
          baseRawKb: requireFinite(
            safeReadProp(entry, 'baseRawKb', `release notes diff.chunkDiffs[${i}].baseRawKb`),
            'baseRawKb',
          ),
          headRawKb: requireFinite(
            safeReadProp(entry, 'headRawKb', `release notes diff.chunkDiffs[${i}].headRawKb`),
            'headRawKb',
          ),
          deltaRawKb: requireFinite(
            safeReadProp(entry, 'deltaRawKb', `release notes diff.chunkDiffs[${i}].deltaRawKb`),
            'deltaRawKb',
          ),
          deltaGzipKb: requireFinite(
            safeReadProp(entry, 'deltaGzipKb', `release notes diff.chunkDiffs[${i}].deltaGzipKb`),
            'deltaGzipKb',
          ),
          rawHeadroomKb: requireFinite(
            safeReadProp(entry, 'rawHeadroomKb', `release notes diff.chunkDiffs[${i}].rawHeadroomKb`),
            'rawHeadroomKb',
          ),
          gzipHeadroomKb: requireFinite(
            safeReadProp(entry, 'gzipHeadroomKb', `release notes diff.chunkDiffs[${i}].gzipHeadroomKb`),
            'gzipHeadroomKb',
          ),
          overBudget: rawChunkOverBudget,
        });
      }
      validatedChunkDiffs = chunksOut;
    }

    const validatedTruncatedChunkDiffCount = assertOptionalNullableNonNegInt(
      safeReadProp(rawDiff, 'truncatedChunkDiffCount', 'release notes diff.truncatedChunkDiffCount'),
      'truncatedChunkDiffCount',
    );

    let validatedGates: readonly ReleaseNotesGateCheck[] | null = null;
    const rawGates = safeReadProp(rawDiff, 'gates', 'diff.gates');
    if (rawGates !== undefined && rawGates !== null) {
      const gateEntries = safeReadDenseArray(rawGates, 'diff.gates');
      const gatesOut: ReleaseNotesGateCheck[] = [];
      for (let i = 0; i < gateEntries.length; i += 1) {
        const entry: unknown = gateEntries[i];
        if (!isPlainObject(entry)) {
          throw new Error(
            `Invalid diff.gates[${i}] "${formatUntrustedValue(entry)}" (expected plain object).`,
          );
        }
        const id = assertNonEmptyStrField(
          safeReadProp(entry, 'id', `release notes diff.gates[${i}].id`),
          `diff.gates[${i}].id`,
        );
        const rawGateOk = safeReadProp(entry, 'ok', `release notes diff.gates[${i}].ok`);
        if (typeof rawGateOk !== 'boolean') {
          throw new Error(
            `Invalid diff.gates[${i}].ok "${formatUntrustedValue(rawGateOk)}" (expected boolean).`,
          );
        }
        const message = assertNonEmptyStrField(
          safeReadProp(entry, 'message', `release notes diff.gates[${i}].message`),
          `diff.gates[${i}].message`,
        );
        gatesOut.push({ id, ok: rawGateOk, message });
      }
      validatedGates = gatesOut;
    }

    const readDiffProp = (key: string): unknown =>
      safeReadProp(rawDiff, key, `release notes diff.${key}`);
    const headAggregateSha256 = assertNonEmptyStrField(
      readDiffProp('headAggregateSha256'),
      'diff.headAggregateSha256',
    );
    diff = {
      basePackageName: assertNullableNonEmptyStr(readDiffProp('basePackageName'), 'basePackageName'),
      basePackageVersion: assertNullableNonEmptyStr(
        readDiffProp('basePackageVersion'),
        'basePackageVersion',
      ),
      baseAggregateSha256: assertNullableNonEmptyStr(
        readDiffProp('baseAggregateSha256'),
        'baseAggregateSha256',
      ),
      headAggregateSha256,
      jsRawBaseKb: assertNullableFiniteNum(readDiffProp('jsRawBaseKb'), 'jsRawBaseKb'),
      jsRawHeadKb: assertNullableFiniteNum(readDiffProp('jsRawHeadKb'), 'jsRawHeadKb'),
      jsRawDeltaKb: assertNullableFiniteNum(readDiffProp('jsRawDeltaKb'), 'jsRawDeltaKb'),
      jsGzipBaseKb: assertNullableFiniteNum(readDiffProp('jsGzipBaseKb'), 'jsGzipBaseKb'),
      jsGzipHeadKb: assertNullableFiniteNum(readDiffProp('jsGzipHeadKb'), 'jsGzipHeadKb'),
      jsGzipDeltaKb: assertNullableFiniteNum(readDiffProp('jsGzipDeltaKb'), 'jsGzipDeltaKb'),
      addedChunks: assertNullableNonNegInt(readDiffProp('addedChunks'), 'addedChunks'),
      removedChunks: assertNullableNonNegInt(readDiffProp('removedChunks'), 'removedChunks'),
      regressedChunks: assertNullableNonNegInt(readDiffProp('regressedChunks'), 'regressedChunks'),
      improvedChunks: assertNullableNonNegInt(readDiffProp('improvedChunks'), 'improvedChunks'),
      unchangedChunks: assertNullableNonNegInt(readDiffProp('unchangedChunks'), 'unchangedChunks'),
      overBudgetChunks: assertOptionalNullableNonNegInt(
        readDiffProp('overBudgetChunks'),
        'overBudgetChunks',
      ),
      totalRawBaseKb: assertOptionalNullableFiniteNum(readDiffProp('totalRawBaseKb'), 'totalRawBaseKb'),
      totalRawHeadKb: assertOptionalNullableFiniteNum(readDiffProp('totalRawHeadKb'), 'totalRawHeadKb'),
      totalRawDeltaKb: assertOptionalNullableFiniteNum(
        readDiffProp('totalRawDeltaKb'),
        'totalRawDeltaKb',
      ),
      totalGzipBaseKb: assertOptionalNullableFiniteNum(
        readDiffProp('totalGzipBaseKb'),
        'totalGzipBaseKb',
      ),
      totalGzipHeadKb: assertOptionalNullableFiniteNum(
        readDiffProp('totalGzipHeadKb'),
        'totalGzipHeadKb',
      ),
      totalGzipDeltaKb: assertOptionalNullableFiniteNum(
        readDiffProp('totalGzipDeltaKb'),
        'totalGzipDeltaKb',
      ),
      cssRawBaseKb: assertOptionalNullableFiniteNum(readDiffProp('cssRawBaseKb'), 'cssRawBaseKb'),
      cssRawHeadKb: assertOptionalNullableFiniteNum(readDiffProp('cssRawHeadKb'), 'cssRawHeadKb'),
      cssRawDeltaKb: assertOptionalNullableFiniteNum(readDiffProp('cssRawDeltaKb'), 'cssRawDeltaKb'),
      cssGzipBaseKb: assertOptionalNullableFiniteNum(readDiffProp('cssGzipBaseKb'), 'cssGzipBaseKb'),
      cssGzipHeadKb: assertOptionalNullableFiniteNum(readDiffProp('cssGzipHeadKb'), 'cssGzipHeadKb'),
      cssGzipDeltaKb: assertOptionalNullableFiniteNum(readDiffProp('cssGzipDeltaKb'), 'cssGzipDeltaKb'),
      budgets: validatedBudgets,
      chunkDiffs: validatedChunkDiffs,
      truncatedChunkDiffCount: validatedTruncatedChunkDiffCount,
      gates: validatedGates,
    };
  }

  const lines: string[] = [];
  lines.push(`# Release Handoff — \`${pkgName}@${pkgVer}\``);
  lines.push('');
  lines.push('## Release Summary');
  lines.push('');
  lines.push(`- **Package**: \`${pkgName}@${pkgVer}\``);
  lines.push(`- **Mode**: \`${mode}\``);
  lines.push(`- **BuildSHA**: \`${aggSha}\``);
  lines.push(`- **ArchiveSHA**: \`${archSha}\``);
  lines.push(
    `- **Archive**: \`${archiveFile}\` (\`${archiveBytes} B\` / \`${archiveKb} kB\`, \`${archiveFileCount}\` files)`,
  );
  lines.push(`- **Checksum Sidecar**: \`${sha256File}\``);
  lines.push(`- **Budgets**: \`${budgetsOk ? 'PASS' : 'FAIL'}\``);
  lines.push(`- **Preview Smoke**: \`${smoke !== null ? (smoke.ok ? 'PASS' : 'FAIL') : 'NOT INCLUDED'}\``);

  if (diff !== null) {
    lines.push('');
    lines.push('## Diff Summary');
    lines.push('');
    const baseLabel =
      diff.basePackageName !== null && diff.basePackageVersion !== null
        ? `${sanitizeMarkdownInlineOrNa(diff.basePackageName)}@${sanitizeMarkdownInlineOrNa(diff.basePackageVersion)}`
        : 'baseline';
    const baseShaLabel =
      diff.baseAggregateSha256 !== null
        ? sanitizeMarkdownInlineOrNa(diff.baseAggregateSha256).slice(0, 12)
        : 'unknown';
    const headShaLabel = sanitizeMarkdownInlineOrNa(diff.headAggregateSha256).slice(0, 12);
    lines.push(
      `- **Baseline -> Head**: \`${baseLabel}\` (\`${baseShaLabel}\`) -> \`${pkgName}@${pkgVer}\` (\`${headShaLabel}\`)`,
    );
    if (
      diff.totalRawBaseKb !== undefined &&
      diff.totalRawBaseKb !== null &&
      diff.totalRawHeadKb !== undefined &&
      diff.totalRawHeadKb !== null &&
      diff.totalRawDeltaKb !== undefined &&
      diff.totalRawDeltaKb !== null
    ) {
      lines.push(
        `- **Total Raw**: \`${formatKbBare(diff.totalRawBaseKb)} kB\` -> \`${formatKbBare(diff.totalRawHeadKb)} kB\` (\`${formatSignedKb(diff.totalRawDeltaKb)}\`)`,
      );
    }
    if (
      diff.totalGzipBaseKb !== undefined &&
      diff.totalGzipBaseKb !== null &&
      diff.totalGzipHeadKb !== undefined &&
      diff.totalGzipHeadKb !== null &&
      diff.totalGzipDeltaKb !== undefined &&
      diff.totalGzipDeltaKb !== null
    ) {
      lines.push(
        `- **Total Gzip9**: \`${formatKbBare(diff.totalGzipBaseKb)} kB\` -> \`${formatKbBare(diff.totalGzipHeadKb)} kB\` (\`${formatSignedKb(diff.totalGzipDeltaKb)}\`)`,
      );
    }
    if (diff.jsRawBaseKb !== null && diff.jsRawHeadKb !== null && diff.jsRawDeltaKb !== null) {
      lines.push(
        `- **JS Raw**: \`${formatKbBare(diff.jsRawBaseKb)} kB\` -> \`${formatKbBare(diff.jsRawHeadKb)} kB\` (\`${formatSignedKb(diff.jsRawDeltaKb)}\`)`,
      );
    }
    if (diff.jsGzipBaseKb !== null && diff.jsGzipHeadKb !== null && diff.jsGzipDeltaKb !== null) {
      lines.push(
        `- **JS Gzip9**: \`${formatKbBare(diff.jsGzipBaseKb)} kB\` -> \`${formatKbBare(diff.jsGzipHeadKb)} kB\` (\`${formatSignedKb(diff.jsGzipDeltaKb)}\`)`,
      );
    }
    if (
      diff.cssRawBaseKb !== undefined &&
      diff.cssRawBaseKb !== null &&
      diff.cssRawHeadKb !== undefined &&
      diff.cssRawHeadKb !== null &&
      diff.cssRawDeltaKb !== undefined &&
      diff.cssRawDeltaKb !== null
    ) {
      lines.push(
        `- **CSS Raw**: \`${formatKbBare(diff.cssRawBaseKb)} kB\` -> \`${formatKbBare(diff.cssRawHeadKb)} kB\` (\`${formatSignedKb(diff.cssRawDeltaKb)}\`)`,
      );
    }
    if (
      diff.cssGzipBaseKb !== undefined &&
      diff.cssGzipBaseKb !== null &&
      diff.cssGzipHeadKb !== undefined &&
      diff.cssGzipHeadKb !== null &&
      diff.cssGzipDeltaKb !== undefined &&
      diff.cssGzipDeltaKb !== null
    ) {
      lines.push(
        `- **CSS Gzip9**: \`${formatKbBare(diff.cssGzipBaseKb)} kB\` -> \`${formatKbBare(diff.cssGzipHeadKb)} kB\` (\`${formatSignedKb(diff.cssGzipDeltaKb)}\`)`,
      );
    }
    if (
      diff.addedChunks !== null &&
      diff.removedChunks !== null &&
      diff.regressedChunks !== null &&
      diff.improvedChunks !== null &&
      diff.unchangedChunks !== null
    ) {
      const overBudgetSuffix =
        diff.overBudgetChunks !== undefined && diff.overBudgetChunks !== null
          ? `, overBudget=\`${diff.overBudgetChunks}\``
          : '';
      lines.push(
        `- **Chunks**: added=\`${diff.addedChunks}\`, removed=\`${diff.removedChunks}\`, regressed=\`${diff.regressedChunks}\`, improved=\`${diff.improvedChunks}\`, unchanged=\`${diff.unchangedChunks}\`${overBudgetSuffix}`,
      );
    }

    if (diff.budgets !== undefined && diff.budgets !== null) {
      lines.push('');
      lines.push('### Budget Headroom');
      lines.push('');
      lines.push('| Category | Head (kB) | Limit (kB) | Headroom (kB) | Utilization | Status |');
      lines.push('| --- | ---: | ---: | ---: | ---: | --- |');
      const budgetRows: readonly [string, ReleaseNotesBudgetMetric][] = [
        ['JS Raw', diff.budgets.jsRaw],
        ['JS Gzip9', diff.budgets.jsGzip],
        ['CSS Raw', diff.budgets.cssRaw],
        ['CSS Gzip9', diff.budgets.cssGzip],
      ];
      for (const [catLabel, m] of budgetRows) {
        lines.push(
          `| ${catLabel} | ${formatKbBare(m.headDecimalKb)} | ${formatKbBare(m.limitDecimalKb)} | ${formatSignedKbBare(m.headroomDecimalKb)} | ${formatUtilPct(m.utilizationPct)} | ${m.overBudget ? 'OVER' : 'OK'} |`,
        );
      }
    }

    if (diff.chunkDiffs !== undefined && diff.chunkDiffs !== null && diff.chunkDiffs.length > 0) {
      lines.push('');
      lines.push('### JS Chunk Breakdown');
      lines.push('');
      lines.push(
        '| Chunk | Status | Base Raw (kB) | Head Raw (kB) | Delta Raw (kB) | Delta Gzip9 (kB) | Raw Headroom (kB) | Gzip9 Headroom (kB) | Budget |',
      );
      lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
      for (const chunk of diff.chunkDiffs) {
        lines.push(
          `| ${sanitizeMarkdownTableCode(chunk.chunkName)} | ${chunk.status} | ${formatKbBare(chunk.baseRawKb)} | ${formatKbBare(chunk.headRawKb)} | ${formatSignedKbBare(chunk.deltaRawKb)} | ${formatSignedKbBare(chunk.deltaGzipKb)} | ${formatSignedKbBare(chunk.rawHeadroomKb)} | ${formatSignedKbBare(chunk.gzipHeadroomKb)} | ${chunk.overBudget ? 'OVER' : 'OK'} |`,
        );
      }
      if (
        diff.truncatedChunkDiffCount !== undefined &&
        diff.truncatedChunkDiffCount !== null &&
        diff.truncatedChunkDiffCount > 0
      ) {
        lines.push('');
        lines.push(`_... (${diff.truncatedChunkDiffCount} additional chunk(s) omitted)_`);
      }
    }

    if (diff.gates !== undefined && diff.gates !== null && diff.gates.length > 0) {
      lines.push('');
      lines.push('### Diff Gates');
      lines.push('');
      lines.push('| Gate | Status | Details |');
      lines.push('| --- | --- | --- |');
      for (const gate of diff.gates) {
        lines.push(
          `| ${sanitizeMarkdownTableCode(gate.id)} | ${gate.ok ? 'PASS' : 'FAIL'} | ${sanitizeMarkdownTableText(gate.message)} |`,
        );
      }
    }
  }

  if (smoke !== null) {
    lines.push('');
    lines.push('## Smoke & Screenshots Summary');
    lines.push('');
    const details: string[] = [];
    if (smoke.rootPreviewOk !== null) {
      details.push(`rootPreview=\`${smoke.rootPreviewOk ? 'PASS' : 'FAIL'}\``);
    }
    if (smoke.subpathOk !== null) {
      details.push(`subpath=\`${smoke.subpathOk ? 'PASS' : 'FAIL'}\``);
    }
    if (smoke.devParityStatus !== null) {
      details.push(`devParity=\`${smoke.devParityStatus}\``);
    }
    const detailSuffix = details.length > 0 ? ` (${details.join(', ')})` : '';
    lines.push(`- **Smoke Status**: \`${smoke.ok ? 'PASS' : 'FAIL'}\`${detailSuffix}`);

    if (smoke.screenshots.length > 0) {
      lines.push(`- **Screenshots**: \`${smoke.screenshots.length}/3\` canonical PNGs verified`);
      for (const shot of smoke.screenshots) {
        lines.push(
          `  - \`${sanitizeMarkdownInlineOrNa(shot.kind)}\`: \`${sanitizeMarkdownInlineOrNa(shot.relativePath)}\` (\`${shot.width}x${shot.height}\`, \`${shot.bytes} B\`, sha256=\`${sanitizeMarkdownInlineOrNa(shot.sha256).slice(0, 16)}\`)`,
        );
      }
    } else {
      lines.push('- **Screenshots**: none included');
    }
  }

  lines.push('');
  lines.push('## Bundle Contents');
  lines.push('');
  lines.push(`- \`${archiveFile}\` — Deterministic offline release archive`);
  lines.push(`- \`${sha256File}\` — Archive SHA-256 checksum sidecar`);
  lines.push(`- \`${NORMALIZED_RECEIPT_FILENAME}\` — Verified release cut receipt`);
  lines.push(`- \`${RELEASE_NOTES_FILENAME}\` — This deterministic release handoff sheet`);
  lines.push(`- \`${SHA256SUMS_FILENAME}\` — Deterministic SHA-256 manifest for all bundle artifacts`);
  if (smoke !== null && smoke.screenshots.length > 0) {
    const sortedShots = [...smoke.screenshots].sort((a, b) =>
      compareAscii(a.relativePath, b.relativePath),
    );
    for (const shot of sortedShots) {
      lines.push(
        `- \`${sanitizeMarkdownInlineOrNa(shot.relativePath)}\` — Canonical \`${sanitizeMarkdownInlineOrNa(shot.kind)}\` screenshot (\`${shot.width}x${shot.height}\`)`,
      );
    }
  }

  lines.push('');
  lines.push('## Verification Commands');
  lines.push('');
  lines.push('Run inside this bundle directory:');
  lines.push('');
  lines.push('```bash');
  lines.push('sha256sum -c SHA256SUMS');
  lines.push('```');
  lines.push('');
  lines.push('Run from the Nightcodex repository root:');
  lines.push('');
  lines.push('```bash');
  lines.push('npm run bundle:release -- --verify <bundle-dir>');
  lines.push('npm run verify:receipt -- <bundle-dir>/receipt.json --bundle-dir <bundle-dir>');
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}

function formatSha256SumsManifest(artifacts: readonly BundledArtifactRecord[]): string {
  const sorted = [...artifacts].sort((a, b) => compareAscii(a.relativePath, b.relativePath));
  const lines: string[] = [];
  for (const item of sorted) {
    lines.push(`${item.sha256}  ${item.relativePath}`);
  }
  return `${lines.join('\n')}\n`;
}

interface PreHashedBundleFile {
  readonly sha256: string;
  readonly bytes: number;
}

function verifySha256SumsManifestWithDigest(
  bundleDir: string,
  options?: VerifySha256SumsOptions,
  resolveMaxBytesForPath?: (relativePath: string) => number,
  preHashedFiles?: ReadonlyMap<string, PreHashedBundleFile>,
): InternalSha256SumsVerifyResult {
  const emptyBytes = new Map<string, number>();
  const rawOptions: unknown = options;
  if (rawOptions !== undefined && !isPlainObject(rawOptions)) {
    const isStringBundleDir = typeof bundleDir === 'string';
    const fallbackBundleDir = isStringBundleDir ? bundleDir : formatUntrustedValue(bundleDir);
    const fallbackManifestPath = isStringBundleDir
      ? path.join(bundleDir.trim().length > 0 ? path.resolve(bundleDir) : bundleDir, SHA256SUMS_FILENAME)
      : `${fallbackBundleDir}/${SHA256SUMS_FILENAME}`;
    return {
      result: {
        ok: false,
        bundleDir: fallbackBundleDir,
        manifestPath: fallbackManifestPath,
        entries: [],
        verifiedFileCount: 0,
        errors: [
          `Invalid SHA256SUMS verify options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
        ],
      },
      manifestSha256: null,
      verifiedBytesByPath: emptyBytes,
      actualBytesByPath: emptyBytes,
      diskDirs: [],
    };
  }
  let manifestFilename: string = SHA256SUMS_FILENAME;
  let maxManifestBytes: number = DEFAULT_MAX_MANIFEST_BYTES;
  let maxFileBytes: number = DEFAULT_MAX_BUNDLE_FILE_BYTES;
  try {
    if (options !== undefined) {
      const rawMf: unknown = options.manifestFilename;
      const rawMm: unknown = options.maxManifestBytes;
      const rawMfBytes: unknown = options.maxFileBytes;
      manifestFilename = (rawMf !== undefined ? rawMf : SHA256SUMS_FILENAME) as string;
      maxManifestBytes = (rawMm !== undefined ? rawMm : DEFAULT_MAX_MANIFEST_BYTES) as number;
      maxFileBytes = (rawMfBytes !== undefined ? rawMfBytes : DEFAULT_MAX_BUNDLE_FILE_BYTES) as number;
    }
  } catch (err: unknown) {
    const isStringBundleDir = typeof bundleDir === 'string';
    const fallbackBundleDir = isStringBundleDir ? bundleDir : formatUntrustedValue(bundleDir);
    const fallbackManifestPath = isStringBundleDir
      ? path.join(bundleDir.trim().length > 0 ? path.resolve(bundleDir) : bundleDir, SHA256SUMS_FILENAME)
      : `${fallbackBundleDir}/${SHA256SUMS_FILENAME}`;
    return {
      result: {
        ok: false,
        bundleDir: fallbackBundleDir,
        manifestPath: fallbackManifestPath,
        entries: [],
        verifiedFileCount: 0,
        errors: [
          `Invalid SHA256SUMS verify options: failed reading option property (${formatUnknownError(err)}).`,
        ],
      },
      manifestSha256: null,
      verifiedBytesByPath: emptyBytes,
      actualBytesByPath: emptyBytes,
      diskDirs: [],
    };
  }
  const errors: string[] = [];

  const isStringBundleDir = typeof bundleDir === 'string';
  const isStringManifest = typeof manifestFilename === 'string';
  const fallbackBundleDir = isStringBundleDir ? bundleDir : formatUntrustedValue(bundleDir);
  const fallbackManifestPath =
    isStringBundleDir && isStringManifest
      ? path.join(bundleDir.trim().length > 0 ? path.resolve(bundleDir) : bundleDir, manifestFilename)
      : `${fallbackBundleDir}/${formatUntrustedValue(manifestFilename)}`;

  const failEarly = (
    bDir: string,
    mPath: string,
    errs: readonly string[],
    mSha256: string | null = null,
  ): InternalSha256SumsVerifyResult => ({
    result: {
      ok: false,
      bundleDir: bDir,
      manifestPath: mPath,
      entries: [],
      verifiedFileCount: 0,
      errors: errs,
    },
    manifestSha256: mSha256,
    verifiedBytesByPath: emptyBytes,
    actualBytesByPath: emptyBytes,
    diskDirs: [],
  });

  if (!isCleanPortableSegment(manifestFilename)) {
    return failEarly(fallbackBundleDir, fallbackManifestPath, [
      `Invalid manifest filename "${formatUntrustedValue(manifestFilename)}".`,
    ]);
  }
  if (!Number.isSafeInteger(maxManifestBytes) || maxManifestBytes <= 0) {
    return failEarly(fallbackBundleDir, fallbackManifestPath, [
      `Invalid maxManifestBytes "${formatUntrustedValue(maxManifestBytes)}" (expected positive safe integer).`,
    ]);
  }
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) {
    return failEarly(fallbackBundleDir, fallbackManifestPath, [
      `Invalid maxFileBytes "${formatUntrustedValue(maxFileBytes)}" (expected positive safe integer).`,
    ]);
  }

  const dirCheck = validateRegularDirectory(bundleDir, 'Bundle directory');
  if (!dirCheck.ok) {
    return failEarly(fallbackBundleDir, fallbackManifestPath, [dirCheck.error]);
  }

  const canonicalBundleDir = dirCheck.canonicalDir;
  const manifestPath = path.join(canonicalBundleDir, manifestFilename);

  let rootEntries: ReadonlySet<string>;
  try {
    rootEntries = new Set(fs.readdirSync(canonicalBundleDir));
  } catch (err: unknown) {
    return failEarly(canonicalBundleDir, manifestPath, [
      `Failed to list bundle directory "${canonicalBundleDir}": ${formatUnknownError(err)}`,
    ]);
  }

  if (!rootEntries.has(manifestFilename)) {
    return failEarly(canonicalBundleDir, manifestPath, [
      `Manifest file "${manifestFilename}" is missing (or differs in filename casing) in "${canonicalBundleDir}".`,
    ]);
  }

  const manifestRead = readRegularFileSafe({
    filePath: manifestPath,
    label: `Manifest file "${manifestFilename}"`,
    expectedParentCanonicalDir: canonicalBundleDir,
    minBytes: 1,
    maxBytes: maxManifestBytes,
    extraTrustedRoot: canonicalBundleDir,
    extraTrustedRootIsCanonical: true,
  });
  if (!manifestRead.ok) {
    return failEarly(canonicalBundleDir, manifestPath, [manifestRead.error]);
  }

  let manifestText: string;
  try {
    manifestText = STRICT_UTF8_DECODER.decode(manifestRead.buffer);
  } catch (err: unknown) {
    return failEarly(
      canonicalBundleDir,
      manifestRead.canonicalPath,
      [`Manifest file "${manifestRead.canonicalPath}" is not valid UTF-8: ${formatUnknownError(err)}`],
      manifestRead.sha256,
    );
  }

  if (manifestText.includes('\r')) {
    errors.push(
      `Manifest file "${manifestFilename}" must use Unix LF ("\\n") line endings, not CRLF/CR.`,
    );
  }
  if (!manifestText.endsWith('\n')) {
    errors.push(`Manifest file "${manifestFilename}" must terminate with a trailing newline.`);
  }

  const normalizedManifestText = manifestText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalizedManifestText.split('\n');
  const effectiveLineCount =
    rawLines.length > 0 && rawLines[rawLines.length - 1] === ''
      ? rawLines.length - 1
      : rawLines.length;

  const entries: Sha256SumsEntry[] = [];
  const seenExact = new Set<string>();
  const seenLower = new Set<string>();
  const seenDirsLowerToExact = new Map<string, string>();
  const manifestLower = manifestFilename.toLowerCase();
  let previousRelPath: string | null = null;
  let diagCount = 0;
  let suppressedDiags = 0;

  const pushDiag = (msg: string): void => {
    if (diagCount < MAX_MANIFEST_DIAGNOSTIC_ERRORS) {
      errors.push(msg);
      diagCount += 1;
    } else {
      suppressedDiags += 1;
    }
  };

  for (let lineIdx = 0; lineIdx < effectiveLineCount; lineIdx += 1) {
    const line = rawLines[lineIdx] ?? '';
    const lineNo = lineIdx + 1;
    if (line.length === 0) {
      pushDiag(`Manifest line ${lineNo} is empty (blank lines are forbidden in ${manifestFilename}).`);
      continue;
    }
    const match = SHA256SUMS_LINE_RE.exec(line);
    if (match === null || match[1] === undefined || match[2] === undefined) {
      pushDiag(
        `Manifest line ${lineNo} does not match "<64-lower-hex>  <posix-rel-path>" format.`,
      );
      continue;
    }
    const sha256 = match[1];
    const relPath = match[2];
    const relErr = validatePortableRelativePosixPath(relPath);
    if (relErr !== null) {
      pushDiag(`Manifest line ${lineNo} path "${relPath}" is invalid: ${relErr}.`);
      continue;
    }
    const relLower = relPath.toLowerCase();
    if (relLower === manifestLower) {
      pushDiag(`Manifest line ${lineNo} must not list "${manifestFilename}" itself.`);
      continue;
    }
    if (seenExact.has(relPath) || seenLower.has(relLower)) {
      pushDiag(`Manifest line ${lineNo} contains duplicate or case-colliding path "${relPath}".`);
      continue;
    }
    if (seenDirsLowerToExact.has(relLower)) {
      pushDiag(
        `Manifest line ${lineNo} file path "${relPath}" collides with directory prefix "${seenDirsLowerToExact.get(relLower)}".`,
      );
      continue;
    }
    const pathSegments = relPath.split('/');
    let dirCollision = false;
    let dirAcc = '';
    for (let sIdx = 0; sIdx < pathSegments.length - 1; sIdx += 1) {
      const seg = pathSegments[sIdx];
      if (seg === undefined) {
        continue;
      }
      dirAcc = dirAcc.length > 0 ? `${dirAcc}/${seg}` : seg;
      const dirLower = dirAcc.toLowerCase();
      if (seenLower.has(dirLower)) {
        pushDiag(
          `Manifest line ${lineNo} directory prefix "${dirAcc}" collides with existing file entry.`,
        );
        dirCollision = true;
        break;
      }
      const existingDir = seenDirsLowerToExact.get(dirLower);
      if (existingDir !== undefined && existingDir !== dirAcc) {
        pushDiag(
          `Manifest line ${lineNo} directory prefix "${dirAcc}" has case-colliding directory "${existingDir}".`,
        );
        dirCollision = true;
        break;
      }
      seenDirsLowerToExact.set(dirLower, dirAcc);
    }
    if (dirCollision) {
      continue;
    }
    if (previousRelPath !== null && compareAscii(previousRelPath, relPath) >= 0) {
      pushDiag(
        `Manifest line ${lineNo} path "${relPath}" is out of deterministic ASCII sort order after "${previousRelPath}".`,
      );
    }
    seenExact.add(relPath);
    seenLower.add(relLower);
    previousRelPath = relPath;
    entries.push({ sha256, relativePath: relPath });
  }

  if (suppressedDiags > 0) {
    errors.push(
      `Manifest "${manifestFilename}" has ${suppressedDiags} additional line format/order error(s).`,
    );
  }
  if (entries.length === 0) {
    errors.push(`Manifest "${manifestFilename}" contains no valid artifact entries.`);
  }

  // Iteratively inventory all files & subdirectories on disk inside canonicalBundleDir, rejecting symlinks, deep trees & non-regular entries.
  const actualDiskFiles = new Set<string>();
  const actualDiskDirs: string[] = [];
  const dirQueue: { readonly absDir: string; readonly relPrefix: string; readonly depth: number }[] = [
    { absDir: canonicalBundleDir, relPrefix: '', depth: 0 },
  ];
  let walkDiagCount = 0;
  let suppressedWalkDiags = 0;
  const pushWalkDiag = (msg: string): void => {
    if (walkDiagCount < MAX_MANIFEST_DIAGNOSTIC_ERRORS) {
      errors.push(msg);
      walkDiagCount += 1;
    } else {
      suppressedWalkDiags += 1;
    }
  };

  while (dirQueue.length > 0) {
    const current = dirQueue.pop();
    if (current === undefined) {
      continue;
    }
    let dirEnts: fs.Dirent[];
    try {
      dirEnts = fs.readdirSync(current.absDir, { withFileTypes: true });
    } catch (err: unknown) {
      pushWalkDiag(`Failed to read bundle directory "${current.absDir}": ${formatUnknownError(err)}`);
      continue;
    }
    dirEnts.sort((a, b) => compareAscii(a.name, b.name));

    for (const ent of dirEnts) {
      const childAbs = path.join(current.absDir, ent.name);
      const childRel = current.relPrefix.length > 0 ? `${current.relPrefix}/${ent.name}` : ent.name;

      let childStat: fs.Stats;
      try {
        childStat = fs.lstatSync(childAbs);
      } catch (err: unknown) {
        pushWalkDiag(`Failed to inspect bundle entry "${childRel}": ${formatUnknownError(err)}`);
        continue;
      }

      if (childStat.isSymbolicLink()) {
        pushWalkDiag(`Bundle contains forbidden symbolic link or junction: "${childRel}".`);
        continue;
      }
      if (childStat.isDirectory()) {
        const nextDepth = current.depth + 1;
        actualDiskDirs.push(childRel);
        if (nextDepth >= MAX_DIR_WALK_DEPTH) {
          pushWalkDiag(
            `Bundle directory "${childRel}" exceeds maximum directory walk depth (${MAX_DIR_WALK_DEPTH}).`,
          );
          continue;
        }
        dirQueue.push({ absDir: childAbs, relPrefix: childRel, depth: nextDepth });
        continue;
      }
      if (!childStat.isFile()) {
        pushWalkDiag(`Bundle contains unsupported non-regular file entry: "${childRel}".`);
        continue;
      }
      if (childRel === manifestFilename) {
        continue;
      }
      actualDiskFiles.add(childRel);
    }
  }
  actualDiskDirs.sort(compareAscii);
  if (suppressedWalkDiags > 0) {
    errors.push(
      `Bundle directory walk suppressed ${suppressedWalkDiags} additional filesystem/symlink error(s).`,
    );
  }

  let verifiedFileCount = 0;
  const verifiedBytesByPath = new Map<string, number>();
  const actualBytesByPath = new Map<string, number>();
  let verifyDiagCount = 0;
  let suppressedVerifyDiags = 0;
  const pushVerifyDiag = (msg: string): void => {
    if (verifyDiagCount < MAX_MANIFEST_DIAGNOSTIC_ERRORS) {
      errors.push(msg);
      verifyDiagCount += 1;
    } else {
      suppressedVerifyDiags += 1;
    }
  };

  for (const entry of entries) {
    if (!actualDiskFiles.has(entry.relativePath)) {
      pushVerifyDiag(
        `Manifest entry "${entry.relativePath}" is missing (or differs in filename casing) in "${canonicalBundleDir}".`,
      );
      continue;
    }

    const absTarget = joinPosixRelativePath(canonicalBundleDir, entry.relativePath);
    const effectiveMaxBytes =
      resolveMaxBytesForPath !== undefined
        ? Math.min(maxFileBytes, resolveMaxBytesForPath(entry.relativePath))
        : maxFileBytes;
    const preHashed = preHashedFiles?.get(entry.relativePath);
    let actualSha256: string;
    let actualBytes: number;
    if (preHashed !== undefined) {
      if (preHashed.bytes > effectiveMaxBytes) {
        pushVerifyDiag(
          `Bundled artifact "${entry.relativePath}" size (${preHashed.bytes} B) is outside allowed bounds (0..${effectiveMaxBytes} B).`,
        );
        continue;
      }
      actualSha256 = preHashed.sha256;
      actualBytes = preHashed.bytes;
    } else {
      const fileHash = hashRegularFileSafe({
        filePath: absTarget,
        label: `Bundled artifact "${entry.relativePath}"`,
        expectedParentCanonicalDir: canonicalBundleDir,
        minBytes: 0,
        maxBytes: effectiveMaxBytes,
        extraTrustedRoot: canonicalBundleDir,
        extraTrustedRootIsCanonical: true,
      });
      if (!fileHash.ok) {
        pushVerifyDiag(fileHash.error);
        continue;
      }
      actualSha256 = fileHash.sha256;
      actualBytes = fileHash.bytes;
    }
    actualBytesByPath.set(entry.relativePath, actualBytes);
    if (actualSha256 !== entry.sha256) {
      pushVerifyDiag(
        `SHA-256 mismatch for "${entry.relativePath}": expected ${entry.sha256}, actual ${actualSha256}.`,
      );
      continue;
    }
    verifiedBytesByPath.set(entry.relativePath, actualBytes);
    verifiedFileCount += 1;
  }

  const unlistedFiles: string[] = [];
  for (const diskRel of actualDiskFiles) {
    if (!seenExact.has(diskRel)) {
      unlistedFiles.push(diskRel);
    }
  }
  unlistedFiles.sort(compareAscii);
  for (const unlisted of unlistedFiles) {
    pushVerifyDiag(`Bundle contains unexpected file not listed in ${manifestFilename}: "${unlisted}".`);
  }

  for (const diskDir of actualDiskDirs) {
    if (seenDirsLowerToExact.get(diskDir.toLowerCase()) !== diskDir) {
      pushVerifyDiag(
        `Bundle contains unexpected directory not declared in ${manifestFilename}: "${diskDir}".`,
      );
    }
  }
  if (suppressedVerifyDiags > 0) {
    errors.push(
      `Manifest verification suppressed ${suppressedVerifyDiags} additional missing/mismatch/unlisted entry error(s).`,
    );
  }

  return {
    result: {
      ok: errors.length === 0,
      bundleDir: canonicalBundleDir,
      manifestPath: manifestRead.canonicalPath,
      entries,
      verifiedFileCount,
      errors,
    },
    manifestSha256: manifestRead.sha256,
    verifiedBytesByPath,
    actualBytesByPath,
    diskDirs: actualDiskDirs,
  };
}

export function verifySha256SumsManifest(
  bundleDir: string,
  options?: VerifySha256SumsOptions,
): Sha256SumsVerifyResult {
  return verifySha256SumsManifestWithDigest(bundleDir, options).result;
}

export function verifyReleaseBundleWithManifest(
  options: VerifyReleaseBundleOptions,
): {
  readonly report: ReleaseBundleVerifyReport;
  readonly verifiedArchiveManifest: VerifiedArchiveManifestInfo | null;
} {
  const start = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    const label = formatUntrustedValue(rawOptions);
    return {
      report: {
        ok: false,
        bundleDir: label,
        receiptPath: `${label}/${NORMALIZED_RECEIPT_FILENAME}`,
        manifestPath: `${label}/${SHA256SUMS_FILENAME}`,
        releaseNotesPath: `${label}/${RELEASE_NOTES_FILENAME}`,
        packageName: null,
        packageVersion: null,
        receiptMode: null,
        archiveSha256: null,
        aggregateSha256: null,
        sha256SumsSha256: null,
        verifiedFileCount: 0,
        screenshotCount: 0,
        manifestVerification: null,
        receiptVerification: null,
        durationMs: roundMs(performance.now() - start),
        errors: [`Invalid verify options "${label}" (expected plain object).`],
      },
      verifiedArchiveManifest: null,
    };
  }
  let rawBundleDirInput: unknown;
  let rawRequireFullInput: unknown;
  let rawRequireSmokeInput: unknown;
  let rawRequireScreenshotsInput: unknown;
  let rawMaxManifestBytesInput: unknown;
  let rawMaxFileBytesInput: unknown;
  let rawMaxReceiptBytesInput: unknown;
  let maxArchiveUncompressedBytes: unknown;
  try {
    rawBundleDirInput = options.bundleDir;
    rawRequireFullInput = options.requireFull;
    rawRequireSmokeInput = options.requireSmoke;
    rawRequireScreenshotsInput = options.requireScreenshots;
    rawMaxManifestBytesInput = options.maxManifestBytes;
    rawMaxFileBytesInput = options.maxFileBytes;
    rawMaxReceiptBytesInput = options.maxReceiptBytes;
    maxArchiveUncompressedBytes = options.maxArchiveUncompressedBytes;
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      report: {
        ok: false,
        bundleDir: '[Object]',
        receiptPath: `[Object]/${NORMALIZED_RECEIPT_FILENAME}`,
        manifestPath: `[Object]/${SHA256SUMS_FILENAME}`,
        releaseNotesPath: `[Object]/${RELEASE_NOTES_FILENAME}`,
        packageName: null,
        packageVersion: null,
        receiptMode: null,
        archiveSha256: null,
        aggregateSha256: null,
        sha256SumsSha256: null,
        verifiedFileCount: 0,
        screenshotCount: 0,
        manifestVerification: null,
        receiptVerification: null,
        durationMs: roundMs(performance.now() - start),
        errors: [`Invalid verify options: failed reading option property (${msg}).`],
      },
      verifiedArchiveManifest: null,
    };
  }
  const rawRequireFull: unknown = rawRequireFullInput !== undefined ? rawRequireFullInput : false;
  const rawRequireSmoke: unknown = rawRequireSmokeInput !== undefined ? rawRequireSmokeInput : false;
  const rawRequireScreenshots: unknown =
    rawRequireScreenshotsInput !== undefined ? rawRequireScreenshotsInput : false;
  const maxManifestBytes = (
    rawMaxManifestBytesInput !== undefined ? rawMaxManifestBytesInput : DEFAULT_MAX_MANIFEST_BYTES
  ) as number;
  const maxFileBytes = (
    rawMaxFileBytesInput !== undefined ? rawMaxFileBytesInput : DEFAULT_MAX_BUNDLE_FILE_BYTES
  ) as number;
  const maxReceiptBytes = (
    rawMaxReceiptBytesInput !== undefined ? rawMaxReceiptBytesInput : MAX_RECEIPT_FILE_BYTES
  ) as number;

  const stringBundleDir: string | null = typeof rawBundleDirInput === 'string' ? rawBundleDirInput : null;
  const fallbackBundleDir =
    stringBundleDir !== null ? stringBundleDir : formatUntrustedValue(rawBundleDirInput);
  const fallbackBase =
    stringBundleDir !== null && stringBundleDir.trim().length > 0
      ? path.resolve(stringBundleDir)
      : fallbackBundleDir;
  const fallbackReceiptPath =
    stringBundleDir !== null
      ? path.join(fallbackBase, NORMALIZED_RECEIPT_FILENAME)
      : `${fallbackBundleDir}/${NORMALIZED_RECEIPT_FILENAME}`;
  const fallbackManifestPath =
    stringBundleDir !== null
      ? path.join(fallbackBase, SHA256SUMS_FILENAME)
      : `${fallbackBundleDir}/${SHA256SUMS_FILENAME}`;
  const fallbackReleaseNotesPath =
    stringBundleDir !== null
      ? path.join(fallbackBase, RELEASE_NOTES_FILENAME)
      : `${fallbackBundleDir}/${RELEASE_NOTES_FILENAME}`;

  const configErrors: string[] = [];
  if (typeof rawRequireFull !== 'boolean') {
    configErrors.push(
      `Invalid requireFull "${formatUntrustedValue(rawRequireFull)}" (expected boolean).`,
    );
  }
  if (typeof rawRequireSmoke !== 'boolean') {
    configErrors.push(
      `Invalid requireSmoke "${formatUntrustedValue(rawRequireSmoke)}" (expected boolean).`,
    );
  }
  if (typeof rawRequireScreenshots !== 'boolean') {
    configErrors.push(
      `Invalid requireScreenshots "${formatUntrustedValue(rawRequireScreenshots)}" (expected boolean).`,
    );
  }
  if (!Number.isSafeInteger(maxManifestBytes) || maxManifestBytes <= 0) {
    configErrors.push(
      `Invalid maxManifestBytes "${formatUntrustedValue(maxManifestBytes)}" (expected positive safe integer).`,
    );
  }
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) {
    configErrors.push(
      `Invalid maxFileBytes "${formatUntrustedValue(maxFileBytes)}" (expected positive safe integer).`,
    );
  }
  if (!Number.isSafeInteger(maxReceiptBytes) || maxReceiptBytes <= 0) {
    configErrors.push(
      `Invalid maxReceiptBytes "${formatUntrustedValue(maxReceiptBytes)}" (expected positive safe integer).`,
    );
  }
  if (
    maxArchiveUncompressedBytes !== undefined &&
    (typeof maxArchiveUncompressedBytes !== 'number' ||
      !Number.isSafeInteger(maxArchiveUncompressedBytes) ||
      maxArchiveUncompressedBytes <= 0)
  ) {
    configErrors.push(
      `Invalid maxArchiveUncompressedBytes "${formatUntrustedValue(maxArchiveUncompressedBytes)}" (expected positive safe integer).`,
    );
  }
  if (configErrors.length > 0) {
    return {
      report: {
        ok: false,
        bundleDir: fallbackBundleDir,
        receiptPath: fallbackReceiptPath,
        manifestPath: fallbackManifestPath,
        releaseNotesPath: fallbackReleaseNotesPath,
        packageName: null,
        packageVersion: null,
        receiptMode: null,
        archiveSha256: null,
        aggregateSha256: null,
        sha256SumsSha256: null,
        verifiedFileCount: 0,
        screenshotCount: 0,
        manifestVerification: null,
        receiptVerification: null,
        durationMs: roundMs(performance.now() - start),
        errors: configErrors,
      },
      verifiedArchiveManifest: null,
    };
  }
  const requireFull = rawRequireFull as boolean;
  const requireSmoke = rawRequireSmoke as boolean;
  const requireScreenshots = rawRequireScreenshots as boolean;
  const validatedMaxArchiveUncompressedBytes = maxArchiveUncompressedBytes as number | undefined;

  // Step 1: Validate bundle directory (read-only; intentionally NO assertSafeOutDir so arbitrary relocated dirs work).
  const dirCheck = validateRegularDirectory(rawBundleDirInput as string, 'Bundle directory');
  if (!dirCheck.ok) {
    return {
      report: {
        ok: false,
        bundleDir: fallbackBundleDir,
        receiptPath: fallbackReceiptPath,
        manifestPath: fallbackManifestPath,
        releaseNotesPath: fallbackReleaseNotesPath,
        packageName: null,
        packageVersion: null,
        receiptMode: null,
        archiveSha256: null,
        aggregateSha256: null,
        sha256SumsSha256: null,
        verifiedFileCount: 0,
        screenshotCount: 0,
        manifestVerification: null,
        receiptVerification: null,
        durationMs: roundMs(performance.now() - start),
        errors: [dirCheck.error],
      },
      verifiedArchiveManifest: null,
    };
  }

  const canonicalBundleDir = dirCheck.canonicalDir;
  const expectedReceiptPath = path.join(canonicalBundleDir, NORMALIZED_RECEIPT_FILENAME);
  const expectedReleaseNotesPath = path.join(canonicalBundleDir, RELEASE_NOTES_FILENAME);

  const errors: string[] = [];
  const seenErrors = new Set<string>();
  const pushError = (msg: string): void => {
    if (!seenErrors.has(msg)) {
      seenErrors.add(msg);
      errors.push(msg);
    }
  };

  // Step 2 & 3: Offline relocated receipt/archive/provenance verification + strict SHA256SUMS manifest verification.
  // Enforce per-artifact-kind tight caps (case-insensitive extensions matching isCleanFilenameWithExt) so lowering
  // maxReceiptBytes/maxArchiveUncompressedBytes rejects oversized files BEFORE hashing up to 128 MiB.
  // Run verifyReleaseReceiptWithManifest once via O_NOFOLLOW + fstatSync + dev/ino and reuse its exact single-read
  // digests for receipt.json, <archive>.tar.gz, and <archive>.tar.gz.sha256 inside SHA256SUMS verification (eliminating
  // 3x/2x redundant reads and closing the Step 2 <-> Step 3 <-> Step 4 TOCTOU window).
  const archiveByteCap =
    validatedMaxArchiveUncompressedBytes !== undefined
      ? Math.min(maxFileBytes, validatedMaxArchiveUncompressedBytes)
      : maxFileBytes;
  const effectiveMaxReceiptBytes = Math.min(maxFileBytes, maxReceiptBytes);
  const resolveBundleEntryMaxBytes = (relativePath: string): number => {
    if (relativePath === NORMALIZED_RECEIPT_FILENAME || relativePath === RELEASE_NOTES_FILENAME) {
      return effectiveMaxReceiptBytes;
    }
    const lowerRel = relativePath.toLowerCase();
    if (lowerRel.endsWith('.sha256') && !relativePath.includes('/')) {
      return Math.min(maxFileBytes, MAX_SHA256_SIDECAR_BYTES, maxReceiptBytes);
    }
    if (lowerRel.endsWith('.tar.gz') && !relativePath.includes('/')) {
      return archiveByteCap;
    }
    if (
      relativePath.startsWith(`${SCREENS_DIR_NAME}/`) &&
      lowerRel.endsWith('.png') &&
      !relativePath.slice(SCREENS_DIR_NAME.length + 1).includes('/')
    ) {
      return Math.min(maxFileBytes, MAX_SCREENSHOT_FILE_BYTES);
    }
    return Math.min(maxFileBytes, Math.max(maxReceiptBytes, archiveByteCap));
  };

  const receiptRes = verifyReleaseReceiptWithManifest({
    receiptPath: expectedReceiptPath,
    bundleDir: canonicalBundleDir,
    requireFull,
    requireSmoke,
    requireScreenshots,
    maxReceiptBytes: effectiveMaxReceiptBytes,
    maxArchiveFileBytes: maxFileBytes,
    ...(validatedMaxArchiveUncompressedBytes !== undefined
      ? { maxArchiveUncompressedBytes: validatedMaxArchiveUncompressedBytes }
      : {}),
  });
  const receiptVerification = receiptRes.report;

  const preHashedFiles = new Map<string, PreHashedBundleFile>();
  if (
    receiptRes.receiptSha256 !== null &&
    receiptRes.receiptBytes !== null &&
    pathsEqual(path.dirname(receiptVerification.receiptPath), canonicalBundleDir) &&
    path.basename(receiptVerification.receiptPath) === NORMALIZED_RECEIPT_FILENAME
  ) {
    preHashedFiles.set(NORMALIZED_RECEIPT_FILENAME, {
      sha256: receiptRes.receiptSha256,
      bytes: receiptRes.receiptBytes,
    });
  }
  if (
    receiptVerification.archivePath !== null &&
    pathsEqual(path.dirname(receiptVerification.archivePath), canonicalBundleDir) &&
    receiptVerification.archiveVerify !== null &&
    receiptVerification.archiveVerify.archiveBytes > 0 &&
    SHA256_HEX_RE.test(receiptVerification.archiveVerify.archiveSha256)
  ) {
    preHashedFiles.set(path.basename(receiptVerification.archivePath), {
      sha256: receiptVerification.archiveVerify.archiveSha256,
      bytes: receiptVerification.archiveVerify.archiveBytes,
    });
  }
  if (
    receiptVerification.sha256FilePath !== null &&
    pathsEqual(path.dirname(receiptVerification.sha256FilePath), canonicalBundleDir) &&
    receiptRes.sha256SidecarSha256 !== null &&
    receiptRes.sha256SidecarBytes !== null
  ) {
    preHashedFiles.set(path.basename(receiptVerification.sha256FilePath), {
      sha256: receiptRes.sha256SidecarSha256,
      bytes: receiptRes.sha256SidecarBytes,
    });
  }

  const manifestWithDigest = verifySha256SumsManifestWithDigest(
    canonicalBundleDir,
    {
      manifestFilename: SHA256SUMS_FILENAME,
      maxManifestBytes,
      maxFileBytes,
    },
    resolveBundleEntryMaxBytes,
    preHashedFiles,
  );
  const manifestVerification = manifestWithDigest.result;
  for (const err of manifestVerification.errors) {
    pushError(err);
  }
  if (!manifestVerification.ok && manifestVerification.errors.length === 0) {
    pushError('SHA256SUMS manifest verification reported ok=false.');
  }

  for (const err of receiptVerification.errors) {
    pushError(err);
  }
  if (!receiptVerification.ok && receiptVerification.errors.length === 0) {
    pushError('Release receipt verification reported ok=false.');
  }

  // Step 4: Cross-check SHA256SUMS inventory vs verified receipt (zero extra/missing artifacts or dirs).
  const manifestEntryByPath = new Map<string, Sha256SumsEntry>();
  for (const entry of manifestVerification.entries) {
    manifestEntryByPath.set(entry.relativePath, entry);
  }

  if (manifestVerification.entries.length > 0) {
    if (!manifestEntryByPath.has(NORMALIZED_RECEIPT_FILENAME)) {
      pushError(`SHA256SUMS is missing required bundle artifact "${NORMALIZED_RECEIPT_FILENAME}".`);
    }
    if (!manifestEntryByPath.has(RELEASE_NOTES_FILENAME)) {
      pushError(`SHA256SUMS is missing required bundle artifact "${RELEASE_NOTES_FILENAME}".`);
    } else if (manifestWithDigest.actualBytesByPath.get(RELEASE_NOTES_FILENAME) === 0) {
      pushError(`Bundled "${RELEASE_NOTES_FILENAME}" must be non-empty.`);
    }
  }

  if (receiptVerification.ok) {
    if (
      !pathsEqual(path.dirname(receiptVerification.receiptPath), canonicalBundleDir) ||
      path.basename(receiptVerification.receiptPath) !== NORMALIZED_RECEIPT_FILENAME
    ) {
      pushError(
        `Verified receipt "${receiptVerification.receiptPath}" does not match exact root file "${expectedReceiptPath}".`,
      );
    }
    if (
      receiptVerification.archivePath === null ||
      receiptVerification.sha256FilePath === null ||
      receiptVerification.archiveVerify === null ||
      !receiptVerification.archiveVerify.ok ||
      !receiptVerification.archiveVerify.budgetsOk ||
      receiptVerification.packageName === null ||
      receiptVerification.packageVersion === null ||
      receiptVerification.receiptMode === null ||
      receiptVerification.archiveSha256 === null ||
      receiptVerification.aggregateSha256 === null
    ) {
      pushError(
        'Release receipt verification succeeded without complete archive/provenance metadata.',
      );
    }
  }

  const verifiedArchivePath = receiptVerification.archivePath;
  const verifiedSha256Path = receiptVerification.sha256FilePath;
  if (verifiedArchivePath !== null && verifiedSha256Path !== null) {
    const archiveInRoot = pathsEqual(path.dirname(verifiedArchivePath), canonicalBundleDir);
    const shaInRoot = pathsEqual(path.dirname(verifiedSha256Path), canonicalBundleDir);
    if (!archiveInRoot) {
      pushError(
        `Verified archive "${verifiedArchivePath}" is not located directly in bundle root "${canonicalBundleDir}".`,
      );
    }
    if (!shaInRoot) {
      pushError(
        `Verified checksum sidecar "${verifiedSha256Path}" is not located directly in bundle root "${canonicalBundleDir}".`,
      );
    }

    if (archiveInRoot && shaInRoot) {
      const archiveBasename = path.basename(verifiedArchivePath);
      const sha256Basename = path.basename(verifiedSha256Path);
      const expectedRelPaths = new Set<string>([
        NORMALIZED_RECEIPT_FILENAME,
        RELEASE_NOTES_FILENAME,
        archiveBasename,
        sha256Basename,
      ]);

      let expectScreensDir = false;
      let hasDeclaredScreenshotNames = false;
      if (receiptVerification.screenshots.checked) {
        const expectedScreensDir = path.join(canonicalBundleDir, SCREENS_DIR_NAME);
        const seenKinds = new Set<ScreenshotKind>();
        for (const shot of receiptVerification.screenshots.files) {
          seenKinds.add(shot.kind);
          if (isCleanFilenameWithExt(shot.filename, '.png')) {
            const shotRel = `${SCREENS_DIR_NAME}/${shot.filename}`;
            expectedRelPaths.add(shotRel);
            expectScreensDir = true;
            hasDeclaredScreenshotNames = true;
            if (shot.ok) {
              if (!pathsEqual(path.dirname(shot.resolvedPath), expectedScreensDir)) {
                pushError(
                  `Verified screenshot "${shot.kind}" ("${shot.resolvedPath}") is not located inside "${expectedScreensDir}".`,
                );
              }
              const manifestShotBytes = manifestWithDigest.verifiedBytesByPath.get(shotRel);
              if (manifestShotBytes !== undefined && manifestShotBytes !== shot.actualBytes) {
                pushError(
                  `Bundled screenshot "${shotRel}" byte size changed between SHA256SUMS verification (${manifestShotBytes} B) and receipt verification (${shot.actualBytes} B).`,
                );
              }
            }
          }
        }
        if (
          receiptVerification.screenshots.files.length === 0 &&
          receiptVerification.screenshots.declaredFilenames !== undefined &&
          receiptVerification.screenshots.declaredFilenames.length > 0
        ) {
          for (const declaredName of receiptVerification.screenshots.declaredFilenames) {
            if (isCleanFilenameWithExt(declaredName, '.png')) {
              expectedRelPaths.add(`${SCREENS_DIR_NAME}/${declaredName}`);
              expectScreensDir = true;
              hasDeclaredScreenshotNames = true;
            }
          }
        }
        if (receiptVerification.screenshots.ok) {
          if (receiptVerification.screenshots.files.length !== SCREENSHOT_KIND_ORDER.length) {
            pushError(
              `Verified receipt screenshots count is ${receiptVerification.screenshots.files.length} (expected ${SCREENSHOT_KIND_ORDER.length}).`,
            );
          }
          for (const reqKind of SCREENSHOT_KIND_ORDER) {
            if (!seenKinds.has(reqKind)) {
              pushError(
                `Verified receipt screenshots is missing required canonical kind "${reqKind}".`,
              );
            }
          }
        }
      }

      const screenshotsInventoryUnresolved =
        !hasDeclaredScreenshotNames && isScreenshotsInventoryUnresolved(receiptVerification);

      if (manifestVerification.entries.length > 0) {
        const sortedExpected = Array.from(expectedRelPaths).sort(compareAscii);
        for (const expectedRel of sortedExpected) {
          if (!manifestEntryByPath.has(expectedRel)) {
            pushError(`SHA256SUMS is missing required bundle artifact "${expectedRel}".`);
          }
        }

        let extraDiagCount = 0;
        let suppressedExtraDiags = 0;
        for (const entry of manifestVerification.entries) {
          if (
            screenshotsInventoryUnresolved &&
            entry.relativePath.startsWith(`${SCREENS_DIR_NAME}/`)
          ) {
            const sub = entry.relativePath.slice(SCREENS_DIR_NAME.length + 1);
            if (!sub.includes('/') && isCleanFilenameWithExt(sub, '.png')) {
              continue;
            }
          }
          if (!expectedRelPaths.has(entry.relativePath)) {
            if (extraDiagCount < MAX_MANIFEST_DIAGNOSTIC_ERRORS) {
              pushError(
                `SHA256SUMS contains unexpected artifact "${entry.relativePath}" not declared by the verified release receipt.`,
              );
              extraDiagCount += 1;
            } else {
              suppressedExtraDiags += 1;
            }
          }
        }
        if (suppressedExtraDiags > 0) {
          pushError(
            `SHA256SUMS contains ${suppressedExtraDiags} additional unexpected artifact(s).`,
          );
        }
      }

      const expectedDirs = new Set<string>(expectScreensDir ? [SCREENS_DIR_NAME] : []);
      let extraDirDiagCount = 0;
      let suppressedExtraDirDiags = 0;
      for (const dirRel of manifestWithDigest.diskDirs) {
        if (screenshotsInventoryUnresolved && dirRel === SCREENS_DIR_NAME) {
          continue;
        }
        if (!expectedDirs.has(dirRel)) {
          if (extraDirDiagCount < MAX_MANIFEST_DIAGNOSTIC_ERRORS) {
            pushError(`Bundle contains unexpected directory "${dirRel}".`);
            extraDirDiagCount += 1;
          } else {
            suppressedExtraDirDiags += 1;
          }
        }
      }
      if (suppressedExtraDirDiags > 0) {
        pushError(`Bundle contains ${suppressedExtraDirDiags} additional unexpected directory(ies).`);
      }

      const manifestArchiveEntry = manifestEntryByPath.get(archiveBasename);
      const expectedArchiveSha =
        receiptVerification.archiveVerify !== null && receiptVerification.archiveVerify.ok
          ? receiptVerification.archiveVerify.archiveSha256
          : receiptVerification.archiveSha256;
      if (
        manifestArchiveEntry !== undefined &&
        expectedArchiveSha !== null &&
        manifestArchiveEntry.sha256 !== expectedArchiveSha
      ) {
        pushError(
          `SHA256SUMS digest for "${archiveBasename}" (${manifestArchiveEntry.sha256}) does not match verified archiveSha256 (${expectedArchiveSha}).`,
        );
      }
      if (receiptVerification.archiveVerify !== null && receiptVerification.archiveVerify.ok) {
        const manifestArchiveBytes = manifestWithDigest.verifiedBytesByPath.get(archiveBasename);
        if (
          manifestArchiveBytes !== undefined &&
          manifestArchiveBytes !== receiptVerification.archiveVerify.archiveBytes
        ) {
          pushError(
            `Bundled archive "${archiveBasename}" byte size changed between SHA256SUMS verification (${manifestArchiveBytes} B) and archive verification (${receiptVerification.archiveVerify.archiveBytes} B).`,
          );
        }
      }

      const manifestReceiptEntry = manifestEntryByPath.get(NORMALIZED_RECEIPT_FILENAME);
      if (receiptVerification.ok && manifestReceiptEntry !== undefined) {
        if (receiptRes.receiptSha256 === null) {
          pushError(
            `Bundled "${NORMALIZED_RECEIPT_FILENAME}" digest was unavailable from receipt verification.`,
          );
        } else if (receiptRes.receiptSha256 !== manifestReceiptEntry.sha256) {
          pushError(
            `Bundled "${NORMALIZED_RECEIPT_FILENAME}" digest (${receiptRes.receiptSha256}) does not match SHA256SUMS entry (${manifestReceiptEntry.sha256}).`,
          );
        }
      }
    }
  }

  const resolvedArchiveSha256 =
    receiptVerification.archiveVerify !== null && receiptVerification.archiveVerify.ok
      ? receiptVerification.archiveVerify.archiveSha256
      : receiptVerification.archiveSha256;
  const resolvedAggregateSha256 =
    receiptVerification.archiveVerify !== null && receiptVerification.archiveVerify.ok
      ? receiptVerification.archiveVerify.aggregateSha256
      : receiptVerification.aggregateSha256;
  const verifiedScreenshotCount = receiptVerification.screenshots.checked
    ? receiptVerification.screenshots.files.filter((f) => f.ok).length
    : 0;

  const ok = errors.length === 0;
  return {
    report: {
      ok,
      bundleDir: canonicalBundleDir,
      receiptPath: expectedReceiptPath,
      manifestPath: manifestVerification.manifestPath,
      releaseNotesPath: expectedReleaseNotesPath,
      packageName: receiptVerification.packageName,
      packageVersion: receiptVerification.packageVersion,
      receiptMode: receiptVerification.receiptMode,
      archiveSha256: resolvedArchiveSha256,
      aggregateSha256: resolvedAggregateSha256,
      sha256SumsSha256: manifestWithDigest.manifestSha256,
      verifiedFileCount: manifestVerification.verifiedFileCount,
      screenshotCount: verifiedScreenshotCount,
      manifestVerification,
      receiptVerification,
      durationMs: roundMs(performance.now() - start),
      errors,
    },
    verifiedArchiveManifest: ok ? receiptRes.verifiedArchiveManifest : null,
  };
}

export function verifyReleaseBundle(
  options: VerifyReleaseBundleOptions,
): ReleaseBundleVerifyReport {
  return verifyReleaseBundleWithManifest(options).report;
}

function readFiniteNumber(obj: Readonly<Record<string, unknown>>, key: string): number | null {
  if (!hasOwn(obj, key)) {
    return null;
  }
  const value = obj[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readSafeNonNegInt(obj: Readonly<Record<string, unknown>>, key: string): number | null {
  if (!hasOwn(obj, key)) {
    return null;
  }
  const value = obj[key];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function extractReleaseNotesDiffSummary(
  parsedReceipt: Readonly<Record<string, unknown>>,
  fallbackHeadAggregateSha256: string,
): ReleaseNotesDiffSummary | null {
  if (!hasOwn(parsedReceipt, 'diff') || parsedReceipt['diff'] === null || parsedReceipt['diff'] === undefined) {
    return null;
  }
  const diff = parsedReceipt['diff'];
  if (!isPlainObject(diff)) {
    return null;
  }

  let basePackageName: string | null = null;
  let basePackageVersion: string | null = null;
  let baseAggregateSha256: string | null = null;
  if (hasOwn(diff, 'base') && isPlainObject(diff['base'])) {
    const base = diff['base'];
    if (isCleanNonEmptyString(base['packageName'])) {
      basePackageName = base['packageName'];
    }
    if (isCleanNonEmptyString(base['packageVersion'])) {
      basePackageVersion = base['packageVersion'];
    }
    if (isLowerSha256Hex(base['aggregateSha256'])) {
      baseAggregateSha256 = base['aggregateSha256'];
    }
  }

  let headAggregateSha256 = fallbackHeadAggregateSha256;
  if (hasOwn(diff, 'head') && isPlainObject(diff['head']) && isLowerSha256Hex(diff['head']['aggregateSha256'])) {
    headAggregateSha256 = diff['head']['aggregateSha256'];
  }

  let jsRawBaseKb: number | null = null;
  let jsRawHeadKb: number | null = null;
  let jsRawDeltaKb: number | null = null;
  let jsGzipBaseKb: number | null = null;
  let jsGzipHeadKb: number | null = null;
  let jsGzipDeltaKb: number | null = null;
  let totalRawBaseKb: number | null = null;
  let totalRawHeadKb: number | null = null;
  let totalRawDeltaKb: number | null = null;
  let totalGzipBaseKb: number | null = null;
  let totalGzipHeadKb: number | null = null;
  let totalGzipDeltaKb: number | null = null;
  let cssRawBaseKb: number | null = null;
  let cssRawHeadKb: number | null = null;
  let cssRawDeltaKb: number | null = null;
  let cssGzipBaseKb: number | null = null;
  let cssGzipHeadKb: number | null = null;
  let cssGzipDeltaKb: number | null = null;
  let budgets: ReleaseNotesBudgetHeadroomSummary | null = null;

  const extractBudgetMetric = (
    container: Readonly<Record<string, unknown>>,
    key: string,
  ): ReleaseNotesBudgetMetric | null => {
    if (!hasOwn(container, key) || !isPlainObject(container[key])) {
      return null;
    }
    const raw = container[key];
    const headDecimalKb = readFiniteNumber(raw, 'headDecimalKb');
    const limitDecimalKb = readFiniteNumber(raw, 'limitDecimalKb');
    const headroomDecimalKb = readFiniteNumber(raw, 'headroomDecimalKb');
    const utilizationPct = readFiniteNumber(raw, 'utilizationPct');
    const overBudget = hasOwn(raw, 'overBudget') && typeof raw['overBudget'] === 'boolean' ? raw['overBudget'] : null;
    if (
      headDecimalKb === null ||
      limitDecimalKb === null ||
      headroomDecimalKb === null ||
      overBudget === null
    ) {
      return null;
    }
    return {
      headDecimalKb,
      limitDecimalKb,
      headroomDecimalKb,
      utilizationPct,
      overBudget,
    };
  };

  if (hasOwn(diff, 'totalsDiff') && isPlainObject(diff['totalsDiff'])) {
    const td = diff['totalsDiff'];
    if (hasOwn(td, 'rawBytes') && isPlainObject(td['rawBytes'])) {
      totalRawBaseKb = readFiniteNumber(td['rawBytes'], 'baseDecimalKb');
      totalRawHeadKb = readFiniteNumber(td['rawBytes'], 'headDecimalKb');
      totalRawDeltaKb = readFiniteNumber(td['rawBytes'], 'deltaDecimalKb');
    }
    if (hasOwn(td, 'gzipBytes') && isPlainObject(td['gzipBytes'])) {
      totalGzipBaseKb = readFiniteNumber(td['gzipBytes'], 'baseDecimalKb');
      totalGzipHeadKb = readFiniteNumber(td['gzipBytes'], 'headDecimalKb');
      totalGzipDeltaKb = readFiniteNumber(td['gzipBytes'], 'deltaDecimalKb');
    }
    if (hasOwn(td, 'jsRawBytes') && isPlainObject(td['jsRawBytes'])) {
      const jr = td['jsRawBytes'];
      jsRawBaseKb = readFiniteNumber(jr, 'baseDecimalKb');
      jsRawHeadKb = readFiniteNumber(jr, 'headDecimalKb');
      jsRawDeltaKb = readFiniteNumber(jr, 'deltaDecimalKb');
    }
    if (hasOwn(td, 'jsGzipBytes') && isPlainObject(td['jsGzipBytes'])) {
      const jg = td['jsGzipBytes'];
      jsGzipBaseKb = readFiniteNumber(jg, 'baseDecimalKb');
      jsGzipHeadKb = readFiniteNumber(jg, 'headDecimalKb');
      jsGzipDeltaKb = readFiniteNumber(jg, 'deltaDecimalKb');
    }
    if (hasOwn(td, 'cssRawBytes') && isPlainObject(td['cssRawBytes'])) {
      cssRawBaseKb = readFiniteNumber(td['cssRawBytes'], 'baseDecimalKb');
      cssRawHeadKb = readFiniteNumber(td['cssRawBytes'], 'headDecimalKb');
      cssRawDeltaKb = readFiniteNumber(td['cssRawBytes'], 'deltaDecimalKb');
    }
    if (hasOwn(td, 'cssGzipBytes') && isPlainObject(td['cssGzipBytes'])) {
      cssGzipBaseKb = readFiniteNumber(td['cssGzipBytes'], 'baseDecimalKb');
      cssGzipHeadKb = readFiniteNumber(td['cssGzipBytes'], 'headDecimalKb');
      cssGzipDeltaKb = readFiniteNumber(td['cssGzipBytes'], 'deltaDecimalKb');
    }
    if (hasOwn(td, 'budgets') && isPlainObject(td['budgets'])) {
      const bObj = td['budgets'];
      const jsRaw = extractBudgetMetric(bObj, 'jsRaw');
      const jsGzip = extractBudgetMetric(bObj, 'jsGzip');
      const cssRaw = extractBudgetMetric(bObj, 'cssRaw');
      const cssGzip = extractBudgetMetric(bObj, 'cssGzip');
      if (jsRaw !== null && jsGzip !== null && cssRaw !== null && cssGzip !== null) {
        budgets = { jsRaw, jsGzip, cssRaw, cssGzip };
      }
    }
  }

  let addedChunks: number | null = null;
  let removedChunks: number | null = null;
  let regressedChunks: number | null = null;
  let improvedChunks: number | null = null;
  let unchangedChunks: number | null = null;
  let overBudgetChunks: number | null = null;

  if (hasOwn(diff, 'summary') && isPlainObject(diff['summary'])) {
    const sum = diff['summary'];
    addedChunks = readSafeNonNegInt(sum, 'addedChunks');
    removedChunks = readSafeNonNegInt(sum, 'removedChunks');
    regressedChunks = readSafeNonNegInt(sum, 'regressedChunks');
    improvedChunks = readSafeNonNegInt(sum, 'improvedChunks');
    unchangedChunks = readSafeNonNegInt(sum, 'unchangedChunks');
    overBudgetChunks = readSafeNonNegInt(sum, 'overBudgetChunks');
  }

  let chunkDiffs: readonly ReleaseNotesChunkDiffEntry[] | null = null;
  let truncatedChunkDiffCount: number | null = null;
  if (hasOwn(diff, 'chunkDiffs') && isSafeArray(diff['chunkDiffs'])) {
    const extracted: ReleaseNotesChunkDiffEntry[] = [];
    for (let i = 0; i < diff['chunkDiffs'].length; i += 1) {
      if (!(i in diff['chunkDiffs'])) {
        continue;
      }
      const rawEntry: unknown = diff['chunkDiffs'][i];
      if (!isPlainObject(rawEntry)) {
        continue;
      }
      const rawName = hasOwn(rawEntry, 'chunkName') ? rawEntry['chunkName'] : null;
      const rawStatus = hasOwn(rawEntry, 'status') ? rawEntry['status'] : null;
      const baseRawBytes = readFiniteNumber(rawEntry, 'baseRawBytes');
      const headRawBytes = readFiniteNumber(rawEntry, 'headRawBytes');
      const deltaRawKb = readFiniteNumber(rawEntry, 'deltaRawDecimalKb');
      const deltaGzipKb = readFiniteNumber(rawEntry, 'deltaGzipDecimalKb');
      const rawHeadroomKb = readFiniteNumber(rawEntry, 'rawHeadroomDecimalKb');
      const gzipHeadroomKb = readFiniteNumber(rawEntry, 'gzipHeadroomDecimalKb');
      const overBudget =
        hasOwn(rawEntry, 'overBudget') && typeof rawEntry['overBudget'] === 'boolean'
          ? rawEntry['overBudget']
          : null;
      if (
        typeof rawName !== 'string' ||
        rawName.trim().length === 0 ||
        typeof rawStatus !== 'string' ||
        !VALID_CHUNK_DIFF_STATUSES.has(rawStatus) ||
        baseRawBytes === null ||
        headRawBytes === null ||
        deltaRawKb === null ||
        deltaGzipKb === null ||
        rawHeadroomKb === null ||
        gzipHeadroomKb === null ||
        overBudget === null
      ) {
        continue;
      }
      extracted.push({
        chunkName: rawName,
        status: rawStatus as ReleaseNotesChunkDiffStatus,
        baseRawKb: roundKb(bytesToDecimalKb(baseRawBytes)),
        headRawKb: roundKb(bytesToDecimalKb(headRawBytes)),
        deltaRawKb,
        deltaGzipKb,
        rawHeadroomKb,
        gzipHeadroomKb,
        overBudget,
      });
    }
    if (extracted.length > 0) {
      extracted.sort((a, b) => compareAscii(a.chunkName, b.chunkName));
      if (extracted.length > MAX_RELEASE_NOTES_CHUNK_DIFFS) {
        truncatedChunkDiffCount = extracted.length - MAX_RELEASE_NOTES_CHUNK_DIFFS;
        chunkDiffs = extracted.slice(0, MAX_RELEASE_NOTES_CHUNK_DIFFS);
      } else {
        truncatedChunkDiffCount = 0;
        chunkDiffs = extracted;
      }
    }
  }

  let gates: readonly ReleaseNotesGateCheck[] | null = null;
  if (
    hasOwn(diff, 'gates') &&
    isPlainObject(diff['gates']) &&
    hasOwn(diff['gates'], 'checks') &&
    isSafeArray(diff['gates']['checks'])
  ) {
    const rawChecks = diff['gates']['checks'];
    const extractedGates: ReleaseNotesGateCheck[] = [];
    for (let i = 0; i < rawChecks.length && extractedGates.length < MAX_RELEASE_NOTES_GATES; i += 1) {
      if (!(i in rawChecks)) {
        continue;
      }
      const rawCheck: unknown = rawChecks[i];
      if (!isPlainObject(rawCheck)) {
        continue;
      }
      const id = hasOwn(rawCheck, 'id') ? rawCheck['id'] : null;
      const ok = hasOwn(rawCheck, 'ok') ? rawCheck['ok'] : null;
      const message = hasOwn(rawCheck, 'message') ? rawCheck['message'] : null;
      if (
        typeof id !== 'string' ||
        id.trim().length === 0 ||
        typeof ok !== 'boolean' ||
        typeof message !== 'string' ||
        message.trim().length === 0
      ) {
        continue;
      }
      extractedGates.push({ id, ok, message });
    }
    if (extractedGates.length > 0) {
      gates = extractedGates;
    }
  }

  return {
    basePackageName,
    basePackageVersion,
    baseAggregateSha256,
    headAggregateSha256,
    jsRawBaseKb,
    jsRawHeadKb,
    jsRawDeltaKb,
    jsGzipBaseKb,
    jsGzipHeadKb,
    jsGzipDeltaKb,
    addedChunks,
    removedChunks,
    regressedChunks,
    improvedChunks,
    unchangedChunks,
    ...(overBudgetChunks !== null ? { overBudgetChunks } : {}),
    ...(totalRawBaseKb !== null ? { totalRawBaseKb } : {}),
    ...(totalRawHeadKb !== null ? { totalRawHeadKb } : {}),
    ...(totalRawDeltaKb !== null ? { totalRawDeltaKb } : {}),
    ...(totalGzipBaseKb !== null ? { totalGzipBaseKb } : {}),
    ...(totalGzipHeadKb !== null ? { totalGzipHeadKb } : {}),
    ...(totalGzipDeltaKb !== null ? { totalGzipDeltaKb } : {}),
    ...(cssRawBaseKb !== null ? { cssRawBaseKb } : {}),
    ...(cssRawHeadKb !== null ? { cssRawHeadKb } : {}),
    ...(cssRawDeltaKb !== null ? { cssRawDeltaKb } : {}),
    ...(cssGzipBaseKb !== null ? { cssGzipBaseKb } : {}),
    ...(cssGzipHeadKb !== null ? { cssGzipHeadKb } : {}),
    ...(cssGzipDeltaKb !== null ? { cssGzipDeltaKb } : {}),
    ...(budgets !== null ? { budgets } : {}),
    ...(chunkDiffs !== null ? { chunkDiffs } : {}),
    ...(truncatedChunkDiffCount !== null ? { truncatedChunkDiffCount } : {}),
    ...(gates !== null ? { gates } : {}),
  };
}

function extractReleaseNotesSmokeSummary(
  parsedReceipt: Readonly<Record<string, unknown>>,
  screenshotPayloads: readonly VerifiedScreenshotPayload[],
): ReleaseNotesSmokeSummary | null {
  if (!hasOwn(parsedReceipt, 'smoke') || parsedReceipt['smoke'] === null || parsedReceipt['smoke'] === undefined) {
    return null;
  }
  const smoke = parsedReceipt['smoke'];
  if (!isPlainObject(smoke)) {
    return null;
  }

  const smokeOk = smoke['ok'] === true;
  let rootPreviewOk: boolean | null = null;
  if (hasOwn(smoke, 'rootPreview') && isPlainObject(smoke['rootPreview']) && typeof smoke['rootPreview']['ok'] === 'boolean') {
    rootPreviewOk = smoke['rootPreview']['ok'];
  }

  let subpathOk: boolean | null = null;
  if (hasOwn(smoke, 'subpath') && isPlainObject(smoke['subpath']) && typeof smoke['subpath']['ok'] === 'boolean') {
    subpathOk = smoke['subpath']['ok'];
  }

  let devParityStatus: 'PASS' | 'FAIL' | 'SKIPPED' | null = null;
  if (smoke['devParitySkipped'] === true) {
    devParityStatus = 'SKIPPED';
  } else if (hasOwn(smoke, 'devParity') && isPlainObject(smoke['devParity']) && typeof smoke['devParity']['ok'] === 'boolean') {
    devParityStatus = smoke['devParity']['ok'] ? 'PASS' : 'FAIL';
  }

  const payloadByKind = new Map<ScreenshotKind, VerifiedScreenshotPayload>();
  for (const item of screenshotPayloads) {
    payloadByKind.set(item.record.kind, item);
  }
  const orderedShots: ReleaseNotesScreenshotEntry[] = [];
  for (const kind of SCREENSHOT_KIND_ORDER) {
    const found = payloadByKind.get(kind);
    if (found !== undefined) {
      orderedShots.push({
        kind,
        relativePath: found.relativePath,
        bytes: found.bytes,
        width: found.record.width,
        height: found.record.height,
        sha256: found.sha256,
      });
    }
  }

  return {
    ok: smokeOk,
    rootPreviewOk,
    subpathOk,
    devParityStatus,
    screenshots: orderedShots,
  };
}

function assertNoOverlapWithOutDir(
  outCandidates: readonly string[],
  sourceCandidates: readonly string[],
  outDisplay: string,
  sourceLabel: string,
  sourceDisplay: string,
): void {
  for (const outPath of outCandidates) {
    for (const srcPath of sourceCandidates) {
      if (pathsOverlap(outPath, srcPath)) {
        throw new Error(
          `Refusing --out-dir "${outDisplay}": overlaps ${sourceLabel} "${sourceDisplay}".`,
        );
      }
    }
  }
}

function createParentDirsTrackingRoot(targetParentDir: string): string | null {
  const missing: string[] = [];
  let cursor = path.resolve(targetParentDir);
  for (;;) {
    try {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Parent ancestor "${cursor}" is not a regular directory.`);
      }
      break;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw err;
      }
      missing.push(cursor);
      const next = path.dirname(cursor);
      if (pathsEqual(next, cursor)) {
        break;
      }
      cursor = next;
    }
  }

  if (missing.length === 0) {
    return null;
  }

  // Create from outermost missing ancestor inward so we know exact root to prune on rollback.
  const outermostCreated = missing[missing.length - 1]!;
  let deepestCreated: string | null = null;
  try {
    for (let i = missing.length - 1; i >= 0; i -= 1) {
      const dirToCreate = missing[i]!;
      fs.mkdirSync(dirToCreate);
      deepestCreated = dirToCreate;
    }
  } catch (err: unknown) {
    if (deepestCreated !== null) {
      cleanupEmptyCreatedParents(deepestCreated, outermostCreated);
    }
    throw err;
  }
  return outermostCreated;
}

function cleanupEmptyCreatedParents(leafDir: string, outermostCreated: string): void {
  let cursor = path.resolve(leafDir);
  const stop = path.resolve(outermostCreated);
  for (;;) {
    try {
      const entries = fs.readdirSync(cursor);
      if (entries.length > 0) {
        return;
      }
      fs.rmdirSync(cursor);
    } catch {
      return;
    }
    if (pathsEqual(cursor, stop)) {
      return;
    }
    const parent = path.dirname(cursor);
    if (pathsEqual(parent, cursor)) {
      return;
    }
    cursor = parent;
  }
}

interface ScreenshotsInventorySnapshot {
  readonly checked: boolean;
  readonly ok: boolean;
  readonly resolvedDir: unknown;
  readonly filesLen: number;
  readonly errors: readonly string[];
}

function isScreenshotsInventoryUnresolvedFromSnapshot(
  sc: ScreenshotsInventorySnapshot,
): boolean {
  if (!sc.checked || sc.ok || sc.filesLen > 0) {
    return false;
  }
  if (
    sc.errors.some((e) =>
      /does not contain.*screenshots|screenshots\.passed is false|must declare exactly|has invalid filename|does not match filename|missing required canonical kind|duplicate kind|duplicate\/case-colliding filename/i.test(
        e,
      ),
    )
  ) {
    return false;
  }
  // Screenshots inventory is unresolved only when the receipt declared valid screenshots
  // but the screenshots directory itself could not be resolved or listed on disk.
  return (
    sc.resolvedDir === null ||
    sc.errors.some((e) => /Failed to list screenshots directory/i.test(e))
  );
}

function isScreenshotsInventoryUnresolved(
  receiptVerification: ReleaseReceiptVerifyReport,
): boolean {
  const sc = receiptVerification.screenshots;
  return isScreenshotsInventoryUnresolvedFromSnapshot({
    checked: sc.checked,
    ok: sc.ok,
    resolvedDir: sc.resolvedDir,
    filesLen: sc.files.length,
    errors: sc.errors,
  });
}

export function bundleReleaseArtifacts(options: BundleReleaseOptions): ReleaseBundleReport {
  const start = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid bundle options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const rawForceInput: unknown = safeReadProp(rawOptions, 'force', 'bundle options.force');
  const rawRequireFullInput: unknown = safeReadProp(
    rawOptions,
    'requireFull',
    'bundle options.requireFull',
  );
  const rawRequireSmokeInput: unknown = safeReadProp(
    rawOptions,
    'requireSmoke',
    'bundle options.requireSmoke',
  );
  const rawRequireScreenshotsInput: unknown = safeReadProp(
    rawOptions,
    'requireScreenshots',
    'bundle options.requireScreenshots',
  );
  const rawForce: unknown = rawForceInput !== undefined ? rawForceInput : false;
  const rawRequireFull: unknown = rawRequireFullInput !== undefined ? rawRequireFullInput : false;
  const rawRequireSmoke: unknown = rawRequireSmokeInput !== undefined ? rawRequireSmokeInput : false;
  const rawRequireScreenshots: unknown =
    rawRequireScreenshotsInput !== undefined ? rawRequireScreenshotsInput : false;
  if (typeof rawForce !== 'boolean') {
    throw new Error(`Invalid force "${formatUntrustedValue(rawForce)}" (expected boolean).`);
  }
  if (typeof rawRequireFull !== 'boolean') {
    throw new Error(
      `Invalid requireFull "${formatUntrustedValue(rawRequireFull)}" (expected boolean).`,
    );
  }
  if (typeof rawRequireSmoke !== 'boolean') {
    throw new Error(
      `Invalid requireSmoke "${formatUntrustedValue(rawRequireSmoke)}" (expected boolean).`,
    );
  }
  if (typeof rawRequireScreenshots !== 'boolean') {
    throw new Error(
      `Invalid requireScreenshots "${formatUntrustedValue(rawRequireScreenshots)}" (expected boolean).`,
    );
  }
  const force = rawForce;
  const requireFull = rawRequireFull;
  const requireSmoke = rawRequireSmoke;
  const requireScreenshots = rawRequireScreenshots;
  const rawMaxReceiptBytesOpt: unknown = safeReadProp(
    rawOptions,
    'maxReceiptBytes',
    'bundle options.maxReceiptBytes',
  );
  const rawMaxArchiveUncompressedBytesOpt: unknown = safeReadProp(
    rawOptions,
    'maxArchiveUncompressedBytes',
    'bundle options.maxArchiveUncompressedBytes',
  );
  const rawPreVerifiedArchiveOpt = safeReadProp(
    rawOptions,
    'preVerifiedArchive',
    'bundle options.preVerifiedArchive',
  ) as PreVerifiedArchiveHint | undefined;
  const maxReceiptBytes =
    rawMaxReceiptBytesOpt !== undefined ? rawMaxReceiptBytesOpt : MAX_RECEIPT_FILE_BYTES;
  if (
    typeof maxReceiptBytes !== 'number' ||
    !Number.isSafeInteger(maxReceiptBytes) ||
    maxReceiptBytes <= 0
  ) {
    throw new Error(
      `Invalid maxReceiptBytes "${formatUntrustedValue(maxReceiptBytes)}" (expected positive safe integer).`,
    );
  }
  const validatedMaxReceiptBytesOpt =
    rawMaxReceiptBytesOpt !== undefined ? maxReceiptBytes : undefined;
  let validatedMaxArchiveUncompressedBytesOpt: number | undefined;
  if (rawMaxArchiveUncompressedBytesOpt !== undefined) {
    if (
      typeof rawMaxArchiveUncompressedBytesOpt !== 'number' ||
      !Number.isSafeInteger(rawMaxArchiveUncompressedBytesOpt) ||
      rawMaxArchiveUncompressedBytesOpt <= 0
    ) {
      throw new Error(
        `Invalid maxArchiveUncompressedBytes "${formatUntrustedValue(rawMaxArchiveUncompressedBytesOpt)}" (expected positive safe integer).`,
      );
    }
    validatedMaxArchiveUncompressedBytesOpt = rawMaxArchiveUncompressedBytesOpt;
  }
  const rawRepoRootInput: unknown = safeReadProp(rawOptions, 'repoRoot', 'bundle options.repoRoot');
  const rawRepoRoot: unknown = rawRepoRootInput !== undefined ? rawRepoRootInput : REPO_ROOT;
  if (!isCleanNonEmptyString(rawRepoRoot)) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertValidWindowsPath(rawRepoRoot, rawRepoRoot, 'repoRoot');
  const resolvedRepoRoot = path.resolve(rawRepoRoot);
  assertValidWindowsPath(resolvedRepoRoot, rawRepoRoot, 'repoRoot');
  if (pathsEqual(path.parse(resolvedRepoRoot).root, resolvedRepoRoot)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolvedRepoRoot}": cannot use a filesystem root as repository root.`,
    );
  }

  // Step 1: Validate CLI/API paths & --out-dir upfront BEFORE touching filesystem.
  const rawReceiptPath: unknown = safeReadProp(
    rawOptions,
    'receiptPath',
    'bundle options.receiptPath',
  );
  if (!isCleanNonEmptyString(rawReceiptPath)) {
    throw new Error('Receipt path must be a non-empty valid ".json" file path.');
  }
  assertRawFileNotDirPath(rawReceiptPath, 'receipt path');
  assertValidWindowsPath(rawReceiptPath, rawReceiptPath, 'receipt path');

  const rawOutDir: unknown = safeReadProp(rawOptions, 'outDir', 'bundle options.outDir');
  if (!isCleanNonEmptyString(rawOutDir)) {
    throw new Error('Output directory (--out-dir) must be a non-empty valid path.');
  }
  assertValidWindowsPath(rawOutDir, rawOutDir, '--out-dir');

  const rawSourceBundleDir: unknown = safeReadProp(
    rawOptions,
    'sourceBundleDir',
    'bundle options.sourceBundleDir',
  );
  if (rawSourceBundleDir !== undefined && rawSourceBundleDir !== null) {
    if (!isCleanNonEmptyString(rawSourceBundleDir)) {
      throw new Error('Option --source-bundle-dir must be a non-empty valid directory path.');
    }
    assertValidWindowsPath(
      rawSourceBundleDir,
      rawSourceBundleDir,
      '--source-bundle-dir',
    );
  }

  const rawScreenshotsDir: unknown = safeReadProp(
    rawOptions,
    'screenshotsDir',
    'bundle options.screenshotsDir',
  );
  if (rawScreenshotsDir !== undefined && rawScreenshotsDir !== null) {
    if (!isCleanNonEmptyString(rawScreenshotsDir)) {
      throw new Error('Option --screenshots-dir must be a non-empty valid directory path.');
    }
    assertValidWindowsPath(rawScreenshotsDir, rawScreenshotsDir, '--screenshots-dir');
  }

  const resolvedOutDir = path.resolve(resolvedRepoRoot, rawOutDir);
  assertValidWindowsPath(resolvedOutDir, rawOutDir, '--out-dir');
  // Ensure existing ancestors of --out-dir do not traverse a forbidden symlink/junction BEFORE assertSafeOutDir.
  const outAncestorCheck = findForbiddenSymlinkAncestor(resolvedOutDir, resolvedRepoRoot);
  if (outAncestorCheck.kind === 'symlink') {
    throw new Error(
      `Refusing --out-dir "${resolvedOutDir}": traverses forbidden symbolic link/junction ancestor "${outAncestorCheck.ancestor}".`,
    );
  }
  if (outAncestorCheck.kind === 'error') {
    throw new Error(
      `Refusing --out-dir "${resolvedOutDir}": failed ancestor inspection at "${outAncestorCheck.ancestor}": ${outAncestorCheck.message}`,
    );
  }
  const canonicalOutDir = assertSafeOutDir(resolvedOutDir, resolvedRepoRoot);

  const outCandidates = [resolvedOutDir, canonicalOutDir];
  const resolvedReceiptInput = path.resolve(resolvedRepoRoot, rawReceiptPath);
  assertValidWindowsPath(resolvedReceiptInput, rawReceiptPath, 'receipt path');
  assertNoOverlapWithOutDir(
    outCandidates,
    [resolvedReceiptInput, safeRealpath(resolvedReceiptInput)],
    canonicalOutDir,
    'source receipt',
    resolvedReceiptInput,
  );

  let resolvedSrcBundle: string | null = null;
  if (rawSourceBundleDir !== undefined && rawSourceBundleDir !== null) {
    resolvedSrcBundle = path.resolve(resolvedRepoRoot, rawSourceBundleDir as string);
    assertValidWindowsPath(resolvedSrcBundle, rawSourceBundleDir as string, '--source-bundle-dir');
    assertNoOverlapWithOutDir(
      outCandidates,
      [resolvedSrcBundle, safeRealpath(resolvedSrcBundle)],
      canonicalOutDir,
      '--source-bundle-dir',
      resolvedSrcBundle,
    );
  }

  let resolvedShots: string | null = null;
  if (rawScreenshotsDir !== undefined && rawScreenshotsDir !== null) {
    resolvedShots = path.resolve(resolvedRepoRoot, rawScreenshotsDir as string);
    assertValidWindowsPath(resolvedShots, rawScreenshotsDir as string, '--screenshots-dir');
    assertNoOverlapWithOutDir(
      outCandidates,
      [resolvedShots, safeRealpath(resolvedShots)],
      canonicalOutDir,
      '--screenshots-dir',
      resolvedShots,
    );
  }

  // Step 2: Fail-closed source verification BEFORE creating or touching --out-dir.
  const { report: sourceVerification, verifiedArchiveManifest: sourceArchiveManifest } =
    verifyReleaseReceiptWithOptionalManifest({
      receiptPath: resolvedReceiptInput,
      bundleDir: resolvedSrcBundle,
      screenshotsDir: resolvedShots,
      requireFull,
      requireSmoke,
      requireScreenshots,
      ...(validatedMaxReceiptBytesOpt !== undefined
        ? { maxReceiptBytes: validatedMaxReceiptBytesOpt }
        : {}),
      ...(validatedMaxArchiveUncompressedBytesOpt !== undefined
        ? { maxArchiveUncompressedBytes: validatedMaxArchiveUncompressedBytesOpt }
        : {}),
      ...(rawPreVerifiedArchiveOpt !== undefined
        ? { preVerifiedArchive: rawPreVerifiedArchiveOpt }
        : {}),
    });

  if (!sourceVerification.ok) {
    const detail =
      sourceVerification.errors.length > 0
        ? sourceVerification.errors.map((e) => `  - ${e}`).join('\n')
        : '  - verifyReleaseReceipt reported ok=false.';
    throw new Error(
      `Source release receipt verification failed (${sourceVerification.errors.length} error(s)):\n${detail}`,
    );
  }

  const sourceReceiptPath = sourceVerification.receiptPath;
  const sourceArchivePath = sourceVerification.archivePath;
  const sourceSha256Path = sourceVerification.sha256FilePath;
  const archiveVerify = sourceVerification.archiveVerify;
  const packageName = sourceVerification.packageName;
  const packageVersion = sourceVerification.packageVersion;
  const receiptMode = sourceVerification.receiptMode;
  const archiveSha256 = sourceVerification.archiveSha256;
  const aggregateSha256 = sourceVerification.aggregateSha256;

  if (
    sourceArchivePath === null ||
    sourceSha256Path === null ||
    archiveVerify === null ||
    !archiveVerify.ok ||
    !archiveVerify.budgetsOk ||
    packageName === null ||
    packageVersion === null ||
    receiptMode === null ||
    archiveSha256 === null ||
    aggregateSha256 === null
  ) {
    throw new Error(
      'Source release receipt verification succeeded without complete archive/provenance metadata.',
    );
  }

  const verifiedScreenshots: readonly VerifiedScreenshotRecord[] =
    sourceVerification.screenshots.checked && sourceVerification.screenshots.ok
      ? sourceVerification.screenshots.files
      : [];

  // Step 2b: Verify --out-dir does not overlap any resolved canonical source artifact.
  assertNoOverlapWithOutDir(
    outCandidates,
    [sourceReceiptPath],
    canonicalOutDir,
    'source receipt',
    sourceReceiptPath,
  );
  assertNoOverlapWithOutDir(
    outCandidates,
    [sourceArchivePath],
    canonicalOutDir,
    'source archive',
    sourceArchivePath,
  );
  assertNoOverlapWithOutDir(
    outCandidates,
    [sourceSha256Path],
    canonicalOutDir,
    'source archive checksum file',
    sourceSha256Path,
  );
  if (sourceVerification.screenshots.resolvedDir !== null) {
    assertNoOverlapWithOutDir(
      outCandidates,
      [sourceVerification.screenshots.resolvedDir],
      canonicalOutDir,
      'source screenshots directory',
      sourceVerification.screenshots.resolvedDir,
    );
  }
  for (const shot of verifiedScreenshots) {
    assertNoOverlapWithOutDir(
      outCandidates,
      [shot.resolvedPath],
      canonicalOutDir,
      `source screenshot "${shot.kind}"`,
      shot.resolvedPath,
    );
  }

  // Step 2c: Fail closed if --out-dir already exists and --force is not enabled.
  let existingOutStat: fs.Stats | null = null;
  try {
    existingOutStat = fs.lstatSync(canonicalOutDir);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      throw new Error(
        `Refusing --out-dir "${canonicalOutDir}": cannot inspect target (${formatUnknownError(err)}).`,
      );
    }
  }
  if (existingOutStat !== null) {
    if (existingOutStat.isSymbolicLink()) {
      throw new Error(`Refusing --out-dir "${canonicalOutDir}": target must not be a symbolic link.`);
    }
    if (!existingOutStat.isDirectory()) {
      throw new Error(`Refusing --out-dir "${canonicalOutDir}": existing target is not a directory.`);
    }
    if (!force) {
      throw new Error(
        `Refusing to overwrite existing output directory "${canonicalOutDir}" (pass --force to replace it atomically).`,
      );
    }
  }

  // Step 2d: Read & verify all source artifacts with O_NOFOLLOW before mutating disk.
  const archiveBasename = path.basename(sourceArchivePath);
  const sha256Basename = path.basename(sourceSha256Path);
  if (!isCleanFilenameWithExt(archiveBasename, '.tar.gz')) {
    throw new Error(
      `Verified archive basename "${archiveBasename}" is not a clean ".tar.gz" filename.`,
    );
  }
  if (!isCleanFilenameWithExt(sha256Basename, '.sha256')) {
    throw new Error(
      `Verified checksum sidecar basename "${sha256Basename}" is not a clean ".sha256" filename.`,
    );
  }
  if (
    archiveBasename.toLowerCase() === sha256Basename.toLowerCase() ||
    RESERVED_ROOT_BUNDLE_NAMES_LOWER.has(archiveBasename.toLowerCase()) ||
    RESERVED_ROOT_BUNDLE_NAMES_LOWER.has(sha256Basename.toLowerCase())
  ) {
    throw new Error(
      `Verified archive/checksum filenames ("${archiveBasename}", "${sha256Basename}") collide with reserved bundle filenames.`,
    );
  }

  const maxArchiveBytes = Math.max(
    DEFAULT_MAX_BUNDLE_FILE_BYTES,
    rawMaxArchiveUncompressedBytesOpt ?? DEFAULT_MAX_BUNDLE_FILE_BYTES,
  );
  const archiveRead = readRegularFileSafe({
    filePath: sourceArchivePath,
    label: 'Verified release archive',
    expectedParentCanonicalDir: null,
    minBytes: 1,
    maxBytes: maxArchiveBytes,
    extraTrustedRoot: resolvedRepoRoot,
  });
  if (!archiveRead.ok) {
    throw new Error(archiveRead.error);
  }
  if (archiveRead.bytes !== archiveVerify.archiveBytes || archiveRead.sha256 !== archiveSha256) {
    throw new Error(
      `Verified release archive "${sourceArchivePath}" changed on disk before bundling (expected ${archiveVerify.archiveBytes} B / ${archiveSha256}, read ${archiveRead.bytes} B / ${archiveRead.sha256}).`,
    );
  }

  const sha256Read = readRegularFileSafe({
    filePath: sourceSha256Path,
    label: 'Verified archive checksum sidecar',
    expectedParentCanonicalDir: null,
    minBytes: 1,
    maxBytes: MAX_SHA256_SIDECAR_BYTES,
    extraTrustedRoot: resolvedRepoRoot,
  });
  if (!sha256Read.ok) {
    throw new Error(sha256Read.error);
  }
  let sha256SidecarText: string;
  try {
    sha256SidecarText = STRICT_UTF8_DECODER.decode(sha256Read.buffer);
  } catch (err: unknown) {
    throw new Error(
      `Verified archive checksum sidecar "${sourceSha256Path}" is not valid UTF-8: ${formatUnknownError(err)}`,
    );
  }
  const parsedSidecar = parseSha256FileContent(sha256SidecarText);
  if (
    parsedSidecar === null ||
    parsedSidecar.sha256 !== archiveSha256 ||
    parsedSidecar.filename !== archiveBasename
  ) {
    throw new Error(
      `Verified archive checksum sidecar "${sourceSha256Path}" no longer matches archive "${archiveBasename}" (${archiveSha256}).`,
    );
  }

  const receiptRead = readRegularFileSafe({
    filePath: sourceReceiptPath,
    label: 'Verified release receipt',
    expectedParentCanonicalDir: null,
    minBytes: 1,
    maxBytes: maxReceiptBytes,
    extraTrustedRoot: resolvedRepoRoot,
  });
  if (!receiptRead.ok) {
    throw new Error(receiptRead.error);
  }
  let parsedReceiptObj: Readonly<Record<string, unknown>>;
  try {
    const receiptText = STRICT_UTF8_DECODER.decode(receiptRead.buffer);
    const parsedRaw: unknown = JSON.parse(receiptText);
    if (!isPlainObject(parsedRaw)) {
      throw new Error('Receipt JSON root must be a plain JSON object.');
    }
    parsedReceiptObj = parsedRaw;
  } catch (err: unknown) {
    throw new Error(
      `Verified release receipt "${sourceReceiptPath}" could not be parsed before bundling: ${formatUnknownError(err)}`,
    );
  }
  if (
    parsedReceiptObj['archiveSha256'] !== archiveSha256 ||
    parsedReceiptObj['aggregateSha256'] !== aggregateSha256 ||
    parsedReceiptObj['mode'] !== receiptMode ||
    parsedReceiptObj['packageName'] !== packageName ||
    parsedReceiptObj['packageVersion'] !== packageVersion ||
    (parsedReceiptObj['smoke'] !== null && parsedReceiptObj['smoke'] !== undefined) !==
      sourceVerification.smokeIncluded
  ) {
    throw new Error(
      `Verified release receipt "${sourceReceiptPath}" changed on disk before bundling.`,
    );
  }

  const screenshotPayloads: VerifiedScreenshotPayload[] = [];
  const seenShotNamesLower = new Set<string>();
  for (const shot of verifiedScreenshots) {
    if (!shot.ok) {
      throw new Error(`Verified screenshot "${shot.kind}" reported ok=false.`);
    }
    if (!isCleanFilenameWithExt(shot.filename, '.png')) {
      throw new Error(
        `Verified screenshot "${shot.kind}" has invalid filename "${shot.filename}".`,
      );
    }
    const lowerShot = shot.filename.toLowerCase();
    if (seenShotNamesLower.has(lowerShot)) {
      throw new Error(`Duplicate screenshot filename "${shot.filename}".`);
    }
    seenShotNamesLower.add(lowerShot);

    const shotRead = readRegularFileSafe({
      filePath: shot.resolvedPath,
      label: `Verified screenshot "${shot.kind}"`,
      expectedParentCanonicalDir: sourceVerification.screenshots.resolvedDir,
      minBytes: 1,
      maxBytes: MAX_SCREENSHOT_FILE_BYTES,
      extraTrustedRoot: resolvedRepoRoot,
    });
    if (!shotRead.ok) {
      throw new Error(shotRead.error);
    }
    if (shotRead.bytes !== shot.expectedBytes) {
      throw new Error(
        `Verified screenshot "${shot.kind}" ("${shot.filename}") size changed on disk (expected ${shot.expectedBytes} B, read ${shotRead.bytes} B).`,
      );
    }
    const pngCheck = inspectPngHeaderBuffer(shotRead.buffer);
    if (
      !pngCheck.ok ||
      pngCheck.info.width !== shot.width ||
      pngCheck.info.height !== shot.height
    ) {
      throw new Error(
        `Verified screenshot "${shot.kind}" ("${shot.filename}") PNG header changed on disk before bundling.`,
      );
    }
    screenshotPayloads.push({
      record: shot,
      relativePath: `${SCREENS_DIR_NAME}/${shot.filename}`,
      buffer: shotRead.buffer,
      bytes: shotRead.bytes,
      sha256: shotRead.sha256,
    });
  }
  screenshotPayloads.sort((a, b) => compareAscii(a.relativePath, b.relativePath));

  // Generate deterministic RELEASE_NOTES.md and SHA256SUMS buffers.
  const diffSummary = extractReleaseNotesDiffSummary(parsedReceiptObj, aggregateSha256);
  const smokeSummary = extractReleaseNotesSmokeSummary(parsedReceiptObj, screenshotPayloads);

  const releaseNotesMarkdown = renderReleaseNotesMarkdown({
    packageName,
    packageVersion,
    mode: receiptMode,
    aggregateSha256,
    archiveSha256,
    archiveFilename: archiveBasename,
    sha256Filename: sha256Basename,
    archiveBytes: archiveRead.bytes,
    archiveFileCount: archiveVerify.fileCount,
    budgetsOk: archiveVerify.budgetsOk,
    diff: diffSummary,
    smoke: smokeSummary,
  });
  const releaseNotesBuffer = Buffer.from(releaseNotesMarkdown, 'utf8');
  const releaseNotesSha256 = sha256Hex(releaseNotesBuffer);

  const artifacts: BundledArtifactRecord[] = [
    {
      kind: 'archive',
      relativePath: archiveBasename,
      bytes: archiveRead.bytes,
      sha256: archiveRead.sha256,
    },
    {
      kind: 'checksum',
      relativePath: sha256Basename,
      bytes: sha256Read.bytes,
      sha256: sha256Read.sha256,
    },
    {
      kind: 'receipt',
      relativePath: NORMALIZED_RECEIPT_FILENAME,
      bytes: receiptRead.bytes,
      sha256: receiptRead.sha256,
    },
    {
      kind: 'notes',
      relativePath: RELEASE_NOTES_FILENAME,
      bytes: releaseNotesBuffer.byteLength,
      sha256: releaseNotesSha256,
    },
  ];
  for (const shot of screenshotPayloads) {
    artifacts.push({
      kind: 'screenshot',
      relativePath: shot.relativePath,
      bytes: shot.bytes,
      sha256: shot.sha256,
    });
  }
  artifacts.sort((a, b) => compareAscii(a.relativePath, b.relativePath));

  const sha256SumsContent = formatSha256SumsManifest(artifacts);
  const sha256SumsBuffer = Buffer.from(sha256SumsContent, 'utf8');
  const sha256SumsSha256 = sha256Hex(sha256SumsBuffer);

  // Step 3: Stage into a sibling temp directory in parent of --out-dir & self-verify.
  const outParent = path.dirname(canonicalOutDir);
  let outermostCreatedParent: string | null = null;
  let stageDir: string | null = null;
  let backupDir: string | null = null;
  let committed = false;

  try {
    outermostCreatedParent = createParentDirsTrackingRoot(outParent);
    const verifiedOutParentReal = resolveStrictRealpath(outParent);
    if (!pathsEqual(verifiedOutParentReal, outParent)) {
      throw new Error(
        `Refusing --out-dir "${canonicalOutDir}": parent directory "${outParent}" resolved to unexpected canonical path "${verifiedOutParentReal}".`,
      );
    }
    const postMkdirAncestorCheck = findForbiddenSymlinkAncestor(canonicalOutDir, resolvedRepoRoot);
    if (postMkdirAncestorCheck.kind === 'symlink') {
      throw new Error(
        `Refusing --out-dir "${canonicalOutDir}": parent directory traverses forbidden symbolic link/junction "${postMkdirAncestorCheck.ancestor}".`,
      );
    }
    if (postMkdirAncestorCheck.kind === 'error') {
      throw new Error(
        `Refusing --out-dir "${canonicalOutDir}": parent verification failed at "${postMkdirAncestorCheck.ancestor}": ${postMkdirAncestorCheck.message}`,
      );
    }
    const nonce = crypto.randomBytes(6).toString('hex');
    stageDir = fs.mkdtempSync(
      path.join(outParent, `.nightcodex-bundle-stage-${process.pid}-${nonce}-`),
    );

    fs.writeFileSync(path.join(stageDir, archiveBasename), archiveRead.buffer, { flag: 'wx' });
    fs.writeFileSync(path.join(stageDir, sha256Basename), sha256Read.buffer, { flag: 'wx' });
    fs.writeFileSync(path.join(stageDir, NORMALIZED_RECEIPT_FILENAME), receiptRead.buffer, {
      flag: 'wx',
    });
    fs.writeFileSync(path.join(stageDir, RELEASE_NOTES_FILENAME), releaseNotesBuffer, {
      flag: 'wx',
    });

    if (screenshotPayloads.length > 0) {
      const stagedScreensDir = path.join(stageDir, SCREENS_DIR_NAME);
      fs.mkdirSync(stagedScreensDir);
      for (const shot of screenshotPayloads) {
        fs.writeFileSync(path.join(stagedScreensDir, shot.record.filename), shot.buffer, {
          flag: 'wx',
        });
      }
    }

    fs.writeFileSync(path.join(stageDir, SHA256SUMS_FILENAME), sha256SumsBuffer, { flag: 'wx' });

    // Post-stage self-verification #1: full offline receipt & archive & PNG verification on staged bundle.
    // Reuses verified source archiveVerify ONLY after on-disk O_NOFOLLOW SHA-256 + .sha256 sidecar verification passes.
    const stagedVerification = verifyReleaseReceipt({
      receiptPath: path.join(stageDir, NORMALIZED_RECEIPT_FILENAME),
      bundleDir: stageDir,
      requireFull,
      requireSmoke,
      requireScreenshots,
      ...(validatedMaxReceiptBytesOpt !== undefined
        ? { maxReceiptBytes: validatedMaxReceiptBytesOpt }
        : {}),
      ...(validatedMaxArchiveUncompressedBytesOpt !== undefined
        ? { maxArchiveUncompressedBytes: validatedMaxArchiveUncompressedBytesOpt }
        : {}),
      preVerifiedArchive: {
        archiveSha256,
        archiveVerify,
        verifiedMaxUncompressedBytes:
          validatedMaxArchiveUncompressedBytesOpt ?? DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES,
        ...(sourceArchiveManifest !== null ? { verifiedManifest: sourceArchiveManifest } : {}),
      },
    });
    if (!stagedVerification.ok) {
      const detail =
        stagedVerification.errors.length > 0
          ? stagedVerification.errors.map((e) => `  - ${e}`).join('\n')
          : '  - verifyReleaseReceipt reported ok=false on staged bundle.';
      throw new Error(`Post-stage receipt self-verification failed:\n${detail}`);
    }
    const stagedArchiveVerify = stagedVerification.archiveVerify;
    const stagedShotsByKind = new Map(
      stagedVerification.screenshots.files.map((f) => [f.kind, f] as const),
    );
    const screenshotsMatch =
      stagedVerification.screenshots.files.length === screenshotPayloads.length &&
      screenshotPayloads.every((expected) => {
        const actual = stagedShotsByKind.get(expected.record.kind);
        return (
          actual !== undefined &&
          actual.ok &&
          actual.filename === expected.record.filename &&
          actual.actualBytes === expected.bytes &&
          actual.width === expected.record.width &&
          actual.height === expected.record.height
        );
      });
    if (
      stagedVerification.receiptMode !== receiptMode ||
      stagedVerification.packageName !== packageName ||
      stagedVerification.packageVersion !== packageVersion ||
      stagedVerification.smokeIncluded !== sourceVerification.smokeIncluded ||
      stagedVerification.archiveSha256 !== archiveSha256 ||
      stagedVerification.aggregateSha256 !== aggregateSha256 ||
      stagedArchiveVerify === null ||
      !stagedArchiveVerify.ok ||
      !stagedArchiveVerify.budgetsOk ||
      stagedArchiveVerify.archiveBytes !== archiveRead.bytes ||
      stagedArchiveVerify.fileCount !== archiveVerify.fileCount ||
      !screenshotsMatch
    ) {
      throw new Error(
        'Post-stage receipt self-verification provenance diverged from verified source receipt.',
      );
    }

    // Post-stage self-verification #2: independent SHA256SUMS verification against on-disk bytes.
    const manifestVerification = verifySha256SumsManifest(stageDir, {
      maxFileBytes: maxArchiveBytes,
    });
    if (!manifestVerification.ok) {
      const detail = manifestVerification.errors.map((e) => `  - ${e}`).join('\n');
      throw new Error(`Post-stage SHA256SUMS self-verification failed:\n${detail}`);
    }
    if (manifestVerification.verifiedFileCount !== artifacts.length) {
      throw new Error(
        `Post-stage SHA256SUMS verified ${manifestVerification.verifiedFileCount} file(s), expected ${artifacts.length}.`,
      );
    }

    // Step 4: Atomic commit staged dir -> canonicalOutDir.
    let preCommitStat: fs.Stats | null = null;
    try {
      preCommitStat = fs.lstatSync(canonicalOutDir);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw new Error(
          `Cannot inspect target output directory "${canonicalOutDir}" before commit: ${formatUnknownError(err)}`,
        );
      }
    }

    if (preCommitStat !== null) {
      if (preCommitStat.isSymbolicLink()) {
        throw new Error(
          `Refusing atomic commit to "${canonicalOutDir}": target became a symbolic link.`,
        );
      }
      if (!preCommitStat.isDirectory()) {
        throw new Error(
          `Refusing atomic commit to "${canonicalOutDir}": target is not a directory.`,
        );
      }
      if (!force) {
        throw new Error(
          `Refusing to overwrite existing output directory "${canonicalOutDir}" (pass --force to replace it atomically).`,
        );
      }

      const backupNonce = crypto.randomBytes(6).toString('hex');
      backupDir = path.join(
        outParent,
        `.nightcodex-bundle-backup-${process.pid}-${backupNonce}`,
      );
      fs.renameSync(canonicalOutDir, backupDir);
      try {
        fs.renameSync(stageDir, canonicalOutDir);
        committed = true;
      } catch (commitErr: unknown) {
        // Restore previous output directory on failed swap, explicitly reporting backupDir if rollback also fails.
        let rollbackErr: unknown = null;
        try {
          fs.renameSync(backupDir, canonicalOutDir);
          backupDir = null;
        } catch (rbErr: unknown) {
          rollbackErr = rbErr;
        }
        if (rollbackErr !== null) {
          throw new Error(
            `Failed to atomically commit staged bundle to "${canonicalOutDir}" (${formatUnknownError(commitErr)}); rollback failed (${formatUnknownError(rollbackErr)}) — previous bundle preserved intact at "${backupDir}".`,
          );
        }
        throw new Error(
          `Failed to atomically commit staged bundle to "${canonicalOutDir}": ${formatUnknownError(commitErr)}`,
        );
      }
    } else {
      fs.renameSync(stageDir, canonicalOutDir);
      committed = true;
    }

    const finalOutDir = resolveStrictRealpath(canonicalOutDir);
    return {
      ok: true,
      outDir: finalOutDir,
      sourceReceiptPath,
      receiptPath: path.join(finalOutDir, NORMALIZED_RECEIPT_FILENAME),
      archivePath: path.join(finalOutDir, archiveBasename),
      sha256FilePath: path.join(finalOutDir, sha256Basename),
      releaseNotesPath: path.join(finalOutDir, RELEASE_NOTES_FILENAME),
      sha256SumsPath: path.join(finalOutDir, SHA256SUMS_FILENAME),
      screensDir: screenshotPayloads.length > 0 ? path.join(finalOutDir, SCREENS_DIR_NAME) : null,
      packageName,
      packageVersion,
      receiptMode,
      archiveSha256,
      aggregateSha256,
      archiveBytes: archiveRead.bytes,
      archiveFileCount: archiveVerify.fileCount,
      budgetsOk: archiveVerify.budgetsOk,
      smokeIncluded: sourceVerification.smokeIncluded,
      screenshotCount: screenshotPayloads.length,
      sha256SumsSha256,
      artifacts,
      sourceVerification,
      stagedVerification,
      manifestVerification,
      durationMs: roundMs(performance.now() - start),
      errors: [],
    };
  } finally {
    if (!committed && stageDir !== null) {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of temp staging dir.
      }
    }
    if (committed && backupDir !== null) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of replaced backup dir.
      }
    }
    if (!committed && outermostCreatedParent !== null) {
      cleanupEmptyCreatedParents(outParent, outermostCreatedParent);
    }
  }
}

export function formatBundleUsage(): string {
  return [
    'Usage:',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/bundle.ts <receipt.json> --out-dir <dir> [options]',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/bundle.ts --receipt <receipt.json> --out-dir <dir> [options]',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/bundle.ts --verify <bundle-dir> [options]',
    '',
    'Portable Release Handoff Bundle CLI:',
    '  Bundle mode verifies a release:cut receipt and atomically stages a self-contained handoff',
    '  directory containing the archive, .sha256 sidecar, receipt.json, optional screens/*.png,',
    '  deterministic RELEASE_NOTES.md, and GNU sha256sum-compatible SHA256SUMS.',
    '  Verify mode (--verify) runs a fail-closed read-only audit of a handoff bundle directory',
    '  (SHA256SUMS manifest + offline receipt/archive/provenance/PNG verification + inventory parity).',
    '',
    'Bundle Options:',
    '  --receipt <file.json>        Explicit release:cut receipt JSON path (mutually exclusive with positional)',
    '  --out-dir <dir>              Destination bundle directory (required in bundle mode; staged atomically)',
    '  --source-bundle-dir <dir>    Resolve source archive/.sha256/screens from a relocated bundle directory',
    '  --screenshots-dir <dir>      Override source directory containing the 3 canonical smoke PNGs',
    '  --force                      Atomically replace an existing non-symlink --out-dir',
    '',
    'Verify Options:',
    '  --verify <bundle-dir>        Verify an existing handoff bundle directory (mutually exclusive with bundle options)',
    '',
    'Policy & Output Options:',
    '  --require-full               Fail unless receipt.mode === "full"',
    '  --require-smoke              Fail unless the receipt smoke stage passed',
    '  --require-screenshots        Fail unless receipt includes passed 3 canonical PNGs (explore, battle, final)',
    '  --json                       Emit machine-readable JSON report to stdout',
    '  -h, --help                   Show this help message',
  ].join('\n');
}

const VALUE_TAKING_BUNDLE_FLAGS: ReadonlySet<string> = new Set([
  '--verify',
  '--receipt',
  '--out-dir',
  '--source-bundle-dir',
  '--screenshots-dir',
]);

function formatBundleFiniteFixed2(value: unknown): string {
  return formatFiniteFixedNoNegZero(value, 2);
}

export function formatBundleVerifyHumanReport(report: ReleaseBundleVerifyReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release bundle verify report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release bundle verify report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release bundle verify report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const errorsSnap = safeReadDenseArray(
    safeReadProp(rawReport, 'errors', 'release bundle verify report.errors'),
    'release bundle verify report.errors',
  ).map((item) => formatUntrustedValue(item));

  const rawManifestVer = safeReadProp(
    rawReport,
    'manifestVerification',
    'release bundle verify report.manifestVerification',
  );
  if (rawManifestVer !== null && rawManifestVer !== undefined && !isPlainObject(rawManifestVer)) {
    throw new Error(
      `Invalid release bundle verify report.manifestVerification "${formatUntrustedValue(rawManifestVer)}" (expected plain object or null).`,
    );
  }
  const rawReceiptVer = safeReadProp(
    rawReport,
    'receiptVerification',
    'release bundle verify report.receiptVerification',
  );
  if (rawReceiptVer !== null && rawReceiptVer !== undefined && !isPlainObject(rawReceiptVer)) {
    throw new Error(
      `Invalid release bundle verify report.receiptVerification "${formatUntrustedValue(rawReceiptVer)}" (expected plain object or null).`,
    );
  }
  const manifestVer =
    rawManifestVer !== null && rawManifestVer !== undefined ? rawManifestVer : null;
  const receiptVer =
    rawReceiptVer !== null && rawReceiptVer !== undefined ? rawReceiptVer : null;

  let manifestOk = false;
  let manifestEntriesLen = 0;
  const manifestErrors: string[] = [];
  if (manifestVer !== null) {
    const rawManifestOk = safeReadProp(
      manifestVer,
      'ok',
      'release bundle verify report.manifestVerification.ok',
    );
    if (typeof rawManifestOk !== 'boolean') {
      throw new Error(
        `Invalid release bundle verify report.manifestVerification.ok "${formatUntrustedValue(rawManifestOk)}" (expected boolean).`,
      );
    }
    manifestOk = rawManifestOk;
    const rawManifestEntries = safeReadDenseArray(
      safeReadProp(manifestVer, 'entries', 'release bundle verify report.manifestVerification.entries'),
      'release bundle verify report.manifestVerification.entries',
    );
    manifestEntriesLen = rawManifestEntries.length;

    const rawManifestErrors = safeReadDenseArray(
      safeReadProp(manifestVer, 'errors', 'release bundle verify report.manifestVerification.errors'),
      'release bundle verify report.manifestVerification.errors',
    );
    for (let i = 0; i < rawManifestErrors.length; i += 1) {
      manifestErrors.push(formatUntrustedValue(rawManifestErrors[i]));
    }
  }

  let receiptSmokeIncluded = false;
  let receiptArchivePath: unknown = null;
  let receiptSha256FilePath: unknown = null;
  const receiptErrors: string[] = [];
  const receiptChecksSnap: Array<{
    readonly id: string;
    readonly tag: 'PASS' | 'FAIL' | 'SKIP';
    readonly summary: string;
  }> = [];
  let receiptScreenshotsSnap: ScreenshotsInventorySnapshot | null = null;
  if (receiptVer !== null) {
    const rawReceiptSmokeIncluded = safeReadProp(
      receiptVer,
      'smokeIncluded',
      'release bundle verify report.receiptVerification.smokeIncluded',
    );
    if (typeof rawReceiptSmokeIncluded !== 'boolean') {
      throw new Error(
        `Invalid release bundle verify report.receiptVerification.smokeIncluded "${formatUntrustedValue(rawReceiptSmokeIncluded)}" (expected boolean).`,
      );
    }
    receiptSmokeIncluded = rawReceiptSmokeIncluded;
    receiptArchivePath = safeReadProp(
      receiptVer,
      'archivePath',
      'release bundle verify report.receiptVerification.archivePath',
    );
    receiptSha256FilePath = safeReadProp(
      receiptVer,
      'sha256FilePath',
      'release bundle verify report.receiptVerification.sha256FilePath',
    );

    const rawReceiptErrors = safeReadDenseArray(
      safeReadProp(receiptVer, 'errors', 'release bundle verify report.receiptVerification.errors'),
      'release bundle verify report.receiptVerification.errors',
    );
    for (let i = 0; i < rawReceiptErrors.length; i += 1) {
      receiptErrors.push(formatUntrustedValue(rawReceiptErrors[i]));
    }

    const rawReceiptChecks = safeReadDenseArray(
      safeReadProp(receiptVer, 'checks', 'release bundle verify report.receiptVerification.checks'),
      'release bundle verify report.receiptVerification.checks',
    );
    for (let i = 0; i < rawReceiptChecks.length; i += 1) {
      const check: unknown = rawReceiptChecks[i];
      if (!isPlainObject(check)) {
        throw new Error(
          `Invalid release bundle verify report.receiptVerification.checks[${i}] "${formatUntrustedValue(check)}" (expected plain object).`,
        );
      }
      const status = safeReadProp(
        check,
        'status',
        `release bundle verify report.receiptVerification.checks[${i}].status`,
      );
      receiptChecksSnap.push({
        id: formatUntrustedValue(
          safeReadProp(
            check,
            'id',
            `release bundle verify report.receiptVerification.checks[${i}].id`,
          ),
        ),
        tag: status === 'passed' ? 'PASS' : status === 'failed' ? 'FAIL' : 'SKIP',
        summary: formatUntrustedValue(
          safeReadProp(
            check,
            'summary',
            `release bundle verify report.receiptVerification.checks[${i}].summary`,
          ),
        ),
      });
    }

    const rawReceiptShots = safeReadProp(
      receiptVer,
      'screenshots',
      'release bundle verify report.receiptVerification.screenshots',
    );
    if (!isPlainObject(rawReceiptShots)) {
      throw new Error(
        `Invalid release bundle verify report.receiptVerification.screenshots "${formatUntrustedValue(rawReceiptShots)}" (expected plain object).`,
      );
    }
    const scChecked = safeReadProp(
      rawReceiptShots,
      'checked',
      'release bundle verify report.receiptVerification.screenshots.checked',
    );
    if (typeof scChecked !== 'boolean') {
      throw new Error(
        `Invalid release bundle verify report.receiptVerification.screenshots.checked "${formatUntrustedValue(scChecked)}" (expected boolean).`,
      );
    }
    const scOk = safeReadProp(
      rawReceiptShots,
      'ok',
      'release bundle verify report.receiptVerification.screenshots.ok',
    );
    if (typeof scOk !== 'boolean') {
      throw new Error(
        `Invalid release bundle verify report.receiptVerification.screenshots.ok "${formatUntrustedValue(scOk)}" (expected boolean).`,
      );
    }
    const rawScFiles = safeReadDenseArray(
      safeReadProp(
        rawReceiptShots,
        'files',
        'release bundle verify report.receiptVerification.screenshots.files',
      ),
      'release bundle verify report.receiptVerification.screenshots.files',
    );
    const scErrorsSnap = safeReadDenseArray(
      safeReadProp(
        rawReceiptShots,
        'errors',
        'release bundle verify report.receiptVerification.screenshots.errors',
      ),
      'release bundle verify report.receiptVerification.screenshots.errors',
    ).map((item) => formatUntrustedValue(item));
    receiptScreenshotsSnap = {
      checked: scChecked,
      ok: scOk,
      resolvedDir: safeReadProp(
        rawReceiptShots,
        'resolvedDir',
        'release bundle verify report.receiptVerification.screenshots.resolvedDir',
      ),
      filesLen: rawScFiles.length,
      errors: scErrorsSnap,
    };
  }

  const verifiedFileCountStr = formatUntrustedValue(
    safeReadProp(rawReport, 'verifiedFileCount', 'release bundle verify report.verifiedFileCount'),
  );
  const rawPkgName = safeReadProp(
    rawReport,
    'packageName',
    'release bundle verify report.packageName',
  );
  const rawPkgVer = safeReadProp(
    rawReport,
    'packageVersion',
    'release bundle verify report.packageVersion',
  );
  const rawReceiptMode = safeReadProp(
    rawReport,
    'receiptMode',
    'release bundle verify report.receiptMode',
  );
  const rawArchiveSha = safeReadProp(
    rawReport,
    'archiveSha256',
    'release bundle verify report.archiveSha256',
  );
  const rawAggSha = safeReadProp(
    rawReport,
    'aggregateSha256',
    'release bundle verify report.aggregateSha256',
  );
  const rawSumsSha = safeReadProp(
    rawReport,
    'sha256SumsSha256',
    'release bundle verify report.sha256SumsSha256',
  );
  const rawShotCount = safeReadProp(
    rawReport,
    'screenshotCount',
    'release bundle verify report.screenshotCount',
  );
  const shotCount =
    typeof rawShotCount === 'number' && Number.isFinite(rawShotCount) ? rawShotCount : 0;

  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Bundle Verify — ${rawOk ? 'PASS' : 'FAIL'} (${formatBundleFiniteFixed2(safeReadProp(rawReport, 'durationMs', 'release bundle verify report.durationMs'))} ms)`,
  );
  lines.push(
    `Bundle Dir : ${formatUntrustedValue(safeReadProp(rawReport, 'bundleDir', 'release bundle verify report.bundleDir'))}`,
  );
  lines.push(
    `Receipt    : ${formatUntrustedValue(safeReadProp(rawReport, 'receiptPath', 'release bundle verify report.receiptPath'))}`,
  );
  const manifestSummary =
    manifestVer !== null
      ? `${verifiedFileCountStr}/${manifestEntriesLen} files verified`
      : 'not checked';
  lines.push(
    `Manifest   : ${formatUntrustedValue(safeReadProp(rawReport, 'manifestPath', 'release bundle verify report.manifestPath'))} (${manifestSummary})`,
  );
  lines.push(
    `Notes      : ${formatUntrustedValue(safeReadProp(rawReport, 'releaseNotesPath', 'release bundle verify report.releaseNotesPath'))}`,
  );
  if (
    rawPkgName !== null &&
    rawPkgName !== undefined &&
    rawPkgVer !== null &&
    rawPkgVer !== undefined
  ) {
    const smokeLabel = receiptSmokeIncluded ? 'PASS' : 'NONE';
    const modeLabel =
      rawReceiptMode === null || rawReceiptMode === undefined
        ? 'unknown'
        : formatUntrustedValue(rawReceiptMode);
    lines.push(
      `Package    : ${formatUntrustedValue(rawPkgName)}@${formatUntrustedValue(rawPkgVer)} (mode=${modeLabel}, smoke=${smokeLabel})`,
    );
  }
  if (rawArchiveSha !== null && rawArchiveSha !== undefined) {
    lines.push(`ArchiveSHA : ${formatUntrustedValue(rawArchiveSha)}`);
  }
  if (rawAggSha !== null && rawAggSha !== undefined) {
    lines.push(`BuildSHA   : ${formatUntrustedValue(rawAggSha)}`);
  }
  if (rawSumsSha !== null && rawSumsSha !== undefined) {
    lines.push(`SHA256SUMS : ${formatUntrustedValue(rawSumsSha)}`);
  }
  if (shotCount > 0) {
    lines.push(`Screens    : ${shotCount}/3 canonical PNGs verified`);
  }

  const rows: Array<{
    readonly id: string;
    readonly tag: 'PASS' | 'FAIL' | 'SKIP';
    readonly summary: string;
  }> = [];

  if (manifestVer !== null) {
    rows.push({
      id: 'manifest',
      tag: manifestOk ? 'PASS' : 'FAIL',
      summary: manifestOk
        ? `PASS (${verifiedFileCountStr} file(s) verified)`
        : `FAIL (${manifestErrors.length} error(s))`,
    });
  }
  if (receiptVer !== null) {
    for (const check of receiptChecksSnap) {
      rows.push(check);
    }
  }
  if (manifestVer !== null && receiptVer !== null) {
    const subErrors = new Set<string>([...manifestErrors, ...receiptErrors]);
    const crossCheckErrors = errorsSnap.filter((e) => !subErrors.has(e));
    if (crossCheckErrors.length > 0) {
      rows.push({
        id: 'inventory',
        tag: 'FAIL',
        summary: `FAIL (${crossCheckErrors.length} cross-check error(s))`,
      });
    } else if (manifestEntriesLen === 0) {
      rows.push({
        id: 'inventory',
        tag: 'SKIP',
        summary: 'SKIPPED (SHA256SUMS manifest unavailable)',
      });
    } else if (
      receiptArchivePath === null ||
      receiptArchivePath === undefined ||
      receiptSha256FilePath === null ||
      receiptSha256FilePath === undefined
    ) {
      rows.push({
        id: 'inventory',
        tag: 'SKIP',
        summary: 'SKIPPED (receipt archive metadata unavailable)',
      });
    } else if (!manifestOk) {
      rows.push({
        id: 'inventory',
        tag: 'SKIP',
        summary: 'SKIPPED (SHA256SUMS manifest verification failed)',
      });
    } else if (
      receiptScreenshotsSnap !== null &&
      isScreenshotsInventoryUnresolvedFromSnapshot(receiptScreenshotsSnap)
    ) {
      rows.push({
        id: 'inventory',
        tag: 'SKIP',
        summary: 'SKIPPED (screenshots inventory unavailable)',
      });
    } else {
      rows.push({
        id: 'inventory',
        tag: 'PASS',
        summary: `PASS (${manifestEntriesLen} manifest entry(s) match receipt)`,
      });
    }
  }

  if (rows.length > 0) {
    lines.push('');
    let maxIdLen = 14;
    for (const row of rows) {
      if (row.id.length > maxIdLen) {
        maxIdLen = row.id.length;
      }
    }
    const idWidth = maxIdLen + 2;
    for (const row of rows) {
      lines.push(`  [${row.tag}] ${row.id.padEnd(idWidth)} ${row.summary}`);
    }
  }

  if (errorsSnap.length > 0) {
    lines.push('');
    lines.push(`Errors (${errorsSnap.length}):`);
    for (const err of errorsSnap) {
      lines.push(`  - ${err}`);
    }
  }

  return lines.join('\n');
}

export function formatBundleHumanReport(report: ReleaseBundleReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release bundle report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release bundle report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release bundle report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const rawArtifacts = safeReadDenseArray(
    safeReadProp(rawReport, 'artifacts', 'release bundle report.artifacts'),
    'release bundle report.artifacts',
  );
  const errorsSnap = safeReadDenseArray(
    safeReadProp(rawReport, 'errors', 'release bundle report.errors'),
    'release bundle report.errors',
  ).map((item) => formatUntrustedValue(item));
  let maxRelLen = 18;
  const artifactsSnap: Array<{
    readonly relativePath: string;
    readonly bytes: string;
    readonly sha16: string;
  }> = [];
  for (let i = 0; i < rawArtifacts.length; i += 1) {
    const item: unknown = rawArtifacts[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid release bundle report.artifacts[${i}] "${formatUntrustedValue(item)}" (expected plain object).`,
      );
    }
    const rel = formatUntrustedValue(
      safeReadProp(item, 'relativePath', `release bundle report.artifacts[${i}].relativePath`),
    );
    if (rel.length > maxRelLen) {
      maxRelLen = rel.length;
    }
    artifactsSnap.push({
      relativePath: rel,
      bytes: formatUntrustedValue(
        safeReadProp(item, 'bytes', `release bundle report.artifacts[${i}].bytes`),
      ),
      sha16: formatUntrustedValue(
        safeReadProp(item, 'sha256', `release bundle report.artifacts[${i}].sha256`),
      ).slice(0, 16),
    });
  }

  const rawSmokeIncluded = safeReadProp(
    rawReport,
    'smokeIncluded',
    'release bundle report.smokeIncluded',
  );
  if (typeof rawSmokeIncluded !== 'boolean') {
    throw new Error(
      `Invalid release bundle report.smokeIncluded "${formatUntrustedValue(rawSmokeIncluded)}" (expected boolean).`,
    );
  }
  const rawBudgetsOk = safeReadProp(rawReport, 'budgetsOk', 'release bundle report.budgetsOk');
  if (typeof rawBudgetsOk !== 'boolean') {
    throw new Error(
      `Invalid release bundle report.budgetsOk "${formatUntrustedValue(rawBudgetsOk)}" (expected boolean).`,
    );
  }

  const rawArchivePath = safeReadProp(rawReport, 'archivePath', 'release bundle report.archivePath');
  const archiveBase =
    typeof rawArchivePath === 'string'
      ? path.basename(rawArchivePath)
      : formatUntrustedValue(rawArchivePath);
  const rawScreensDir = safeReadProp(rawReport, 'screensDir', 'release bundle report.screensDir');

  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Bundle — ${rawOk ? 'PASS' : 'FAIL'} (${formatBundleFiniteFixed2(safeReadProp(rawReport, 'durationMs', 'release bundle report.durationMs'))} ms)`,
  );
  lines.push(
    `Package    : ${formatUntrustedValue(safeReadProp(rawReport, 'packageName', 'release bundle report.packageName'))}@${formatUntrustedValue(safeReadProp(rawReport, 'packageVersion', 'release bundle report.packageVersion'))} (mode=${formatUntrustedValue(safeReadProp(rawReport, 'receiptMode', 'release bundle report.receiptMode'))}, smoke=${rawSmokeIncluded ? 'PASS' : 'NONE'})`,
  );
  lines.push(
    `Output Dir : ${formatUntrustedValue(safeReadProp(rawReport, 'outDir', 'release bundle report.outDir'))}`,
  );
  lines.push(
    `Archive    : ${archiveBase} (${formatUntrustedValue(safeReadProp(rawReport, 'archiveBytes', 'release bundle report.archiveBytes'))} B, ${formatUntrustedValue(safeReadProp(rawReport, 'archiveFileCount', 'release bundle report.archiveFileCount'))} files, budgets=${rawBudgetsOk ? 'PASS' : 'FAIL'})`,
  );
  lines.push(
    `ArchiveSHA : ${formatUntrustedValue(safeReadProp(rawReport, 'archiveSha256', 'release bundle report.archiveSha256'))}`,
  );
  lines.push(
    `BuildSHA   : ${formatUntrustedValue(safeReadProp(rawReport, 'aggregateSha256', 'release bundle report.aggregateSha256'))}`,
  );
  lines.push(
    `SHA256SUMS : ${formatUntrustedValue(safeReadProp(rawReport, 'sha256SumsSha256', 'release bundle report.sha256SumsSha256'))} (${artifactsSnap.length} files)`,
  );
  if (rawScreensDir !== null && rawScreensDir !== undefined) {
    lines.push(
      `Screens    : ${formatUntrustedValue(rawScreensDir)} (${formatUntrustedValue(safeReadProp(rawReport, 'screenshotCount', 'release bundle report.screenshotCount'))}/3 PNGs)`,
    );
  }
  lines.push('');
  lines.push(`Bundled Artifacts (${artifactsSnap.length}):`);

  const relWidth = maxRelLen + 2;
  for (const item of artifactsSnap) {
    lines.push(
      `  - ${item.relativePath.padEnd(relWidth)} ${`${item.bytes} B`.padStart(12)}  ${item.sha16}`,
    );
  }

  if (errorsSnap.length > 0) {
    lines.push('');
    lines.push(`Errors (${errorsSnap.length}):`);
    for (const err of errorsSnap) {
      lines.push(`  - ${err}`);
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
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_BUNDLE_FLAGS);

  try {
    const options = parseBundleCliArgs(rawArgs, process.cwd());
    if (options.help) {
      process.stdout.write(`${formatBundleUsage()}\n`);
      return;
    }

    if (options.mode === 'verify') {
      if (options.verifyBundleDir === null) {
        throw new Error('Option --verify requires a non-empty valid path.');
      }
      const report = verifyReleaseBundle({
        bundleDir: options.verifyBundleDir,
        requireFull: options.requireFull,
        requireSmoke: options.requireSmoke,
        requireScreenshots: options.requireScreenshots,
      });

      if (options.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatBundleVerifyHumanReport(report)}\n`);
      }

      if (!report.ok) {
        process.exitCode = 1;
      }
      return;
    }

    if (options.receiptPath === null || options.outDir === null) {
      throw new Error('Both <receipt.json> (or --receipt) and --out-dir <dir> are required.');
    }

    const report = bundleReleaseArtifacts({
      receiptPath: options.receiptPath,
      outDir: options.outDir,
      sourceBundleDir: options.sourceBundleDir,
      screenshotsDir: options.screenshotsDir,
      requireFull: options.requireFull,
      requireSmoke: options.requireSmoke,
      requireScreenshots: options.requireScreenshots,
      force: options.force,
      repoRoot: REPO_ROOT,
    });

    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatBundleHumanReport(report)}\n`);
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
