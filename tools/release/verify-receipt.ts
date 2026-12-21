import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  evaluateBudgetUtilizationCeiling,
  formatFiniteFixedNoNegZero,
  formatUnknownError as formatSafeUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  parseMaxBudgetPct,
  readRegularFileSafeBounded,
  safeReadDenseArray,
  safeReadProp,
  toSafeBufferView,
  validateCliArgv,
  wantsJsonFlagFromRawArgs,
} from './build';
import {
  createDerivedVerifiedArchiveReport,
  lookupVerifiedArchiveBinding,
  parseSha256FileContent,
  verifyAndReadReleaseArchive,
  type ReleaseVerifyReport,
  type VerifiedArchiveManifestInfo,
} from './pack';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

export const MAX_RECEIPT_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MiB (matches pack.ts)
export const MIN_SCREENSHOT_WIDTH = 320;
export const MIN_SCREENSHOT_HEIGHT = 240;

const PNG_HEADER_BYTES = 33; // 8 sig + 4 len + 4 type + 13 IHDR + 4 CRC
const PNG_IHDR_DATA_LENGTH = 13;
const PNG_MAX_DIMENSION = 0x7fffffff;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const INVALID_FILENAME_CHARS_RE = /[\x00-\x1f\x7f<>:"/\\|?*]/;
const WINDOWS_RESERVED_BASENAME_RE =
  /^(?:(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(?:\.|$)|conin\$|conout\$)/i;

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const OPEN_READONLY_NOFOLLOW =
  fs.constants.O_RDONLY |
  (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);

const VALID_PNG_BIT_DEPTHS_BY_COLOR_TYPE: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

export type ReceiptVerificationMode = 'in-place' | 'relocated';
export type ReceiptStageId = 'doctor' | 'preflight' | 'pack' | 'verify-archive' | 'diff' | 'smoke';
export type ReceiptStepStatus = 'passed' | 'failed' | 'skipped';
export type ScreenshotKind = 'explore' | 'battle' | 'final';

export const REQUIRED_RECEIPT_STAGES: readonly ReceiptStageId[] = [
  'preflight',
  'pack',
  'verify-archive',
];

const VALID_RECEIPT_STAGES: ReadonlySet<string> = new Set<ReceiptStageId>([
  'doctor',
  'preflight',
  'pack',
  'verify-archive',
  'diff',
  'smoke',
]);

const VALID_STEP_STATUSES: ReadonlySet<string> = new Set<ReceiptStepStatus>([
  'passed',
  'failed',
  'skipped',
]);

export const REQUIRED_SCREENSHOT_KINDS: readonly ScreenshotKind[] = [
  'explore',
  'battle',
  'final',
];

const VALID_SCREENSHOT_KINDS: ReadonlySet<string> = new Set<ScreenshotKind>(
  REQUIRED_SCREENSHOT_KINDS,
);

export interface VerifyReceiptCliOptions {
  readonly receiptPath: string | null;
  readonly bundleDir: string | null;
  readonly screenshotsDir: string | null;
  readonly requireScreenshots: boolean;
  readonly requireFull: boolean;
  readonly requireSmoke: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

export interface PreVerifiedArchiveHint {
  readonly archiveSha256: string;
  readonly archiveVerify: ReleaseVerifyReport;
  readonly verifiedMaxUncompressedBytes?: number;
  readonly verifiedManifest?: VerifiedArchiveManifestInfo;
}

export interface PreReadJsonReleaseFileToken {
  readonly __preReadJsonReleaseFileBrand: unique symbol;
}

interface PreReadJsonReleaseFileBinding {
  readonly canonicalPath: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly sha256: string;
  readonly bytes: number;
  readonly parsed: unknown;
}

const PRE_READ_JSON_RELEASE_FILE_BINDINGS = new WeakMap<
  object,
  PreReadJsonReleaseFileBinding
>();

function deepFreezeJsonTree(root: unknown): void {
  if (root === null || typeof root !== 'object') {
    return;
  }
  const stack: unknown[] = [root];
  const seen = new Set<object>();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === null || typeof cur !== 'object' || seen.has(cur)) {
      continue;
    }
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) {
        const elem: unknown = cur[i];
        if (elem !== null && typeof elem === 'object') {
          stack.push(elem);
        }
      }
    } else {
      const rec = cur as Record<string, unknown>;
      for (const key of Object.keys(rec)) {
        const val = rec[key];
        if (val !== null && typeof val === 'object') {
          stack.push(val);
        }
      }
    }
    Object.freeze(cur);
  }
}

export function readAndBindJsonReleaseFile(params: {
  readonly filePath: string;
  readonly maxBytes: number;
  readonly label: string;
  readonly expectedStat?: fs.BigIntStats;
}):
  | {
      readonly ok: true;
      readonly canonicalPath: string;
      readonly bytes: number;
      readonly sha256: string;
      readonly parsed: unknown;
      readonly token: PreReadJsonReleaseFileToken;
    }
  | { readonly ok: false; readonly error: string } {
  const rawParams: unknown = params;
  if (!isPlainObject(rawParams)) {
    return {
      ok: false,
      error: `Invalid readAndBindJsonReleaseFile params "${formatUntrustedValue(rawParams)}" (expected plain object).`,
    };
  }
  let rawFilePath: unknown;
  let rawMaxBytes: unknown;
  let rawLabel: unknown;
  let rawExpectedStat: unknown;
  try {
    rawFilePath = safeReadProp(rawParams, 'filePath', 'readAndBindJsonReleaseFile params.filePath');
    rawMaxBytes = safeReadProp(rawParams, 'maxBytes', 'readAndBindJsonReleaseFile params.maxBytes');
    rawLabel = safeReadProp(rawParams, 'label', 'readAndBindJsonReleaseFile params.label');
    rawExpectedStat = safeReadProp(
      rawParams,
      'expectedStat',
      'readAndBindJsonReleaseFile params.expectedStat',
    );
  } catch (err: unknown) {
    return { ok: false, error: formatSafeUnknownError(err) };
  }
  if (!isCleanNonEmptyString(rawFilePath)) {
    return {
      ok: false,
      error: `Invalid filePath "${formatUntrustedValue(rawFilePath)}" (expected non-empty string).`,
    };
  }
  if (typeof rawMaxBytes !== 'number' || !Number.isSafeInteger(rawMaxBytes) || rawMaxBytes <= 0) {
    return {
      ok: false,
      error: `Invalid maxBytes "${formatUntrustedValue(rawMaxBytes)}" (expected positive safe integer).`,
    };
  }
  if (typeof rawLabel !== 'string' || rawLabel.length === 0) {
    return {
      ok: false,
      error: `Invalid label "${formatUntrustedValue(rawLabel)}" (expected non-empty string).`,
    };
  }
  const filePath = rawFilePath;
  const maxBytes = rawMaxBytes;
  const label = rawLabel;

  let expectedDev: bigint | null = null;
  let expectedIno: bigint | null = null;
  if (rawExpectedStat !== undefined) {
    if (rawExpectedStat === null || typeof rawExpectedStat !== 'object') {
      return {
        ok: false,
        error: `Invalid expectedStat "${formatUntrustedValue(rawExpectedStat)}" (expected fs.BigIntStats).`,
      };
    }
    let expDev: unknown;
    let expIno: unknown;
    try {
      expDev = (rawExpectedStat as Record<string, unknown>)['dev'];
      expIno = (rawExpectedStat as Record<string, unknown>)['ino'];
    } catch (err: unknown) {
      return {
        ok: false,
        error: `Invalid expectedStat: ${formatSafeUnknownError(err)}`,
      };
    }
    if (typeof expDev !== 'bigint' || typeof expIno !== 'bigint') {
      return {
        ok: false,
        error: 'Invalid expectedStat (expected bigint dev/ino).',
      };
    }
    expectedDev = expDev;
    expectedIno = expIno;
  }

  const fileCheck = validateRegularNonSymlinkFile(filePath, label, null);
  if (!fileCheck.ok) {
    return { ok: false, error: fileCheck.error };
  }
  if (
    expectedDev !== null &&
    expectedIno !== null &&
    expectedIno !== 0n &&
    fileCheck.lstatIno !== 0n &&
    (expectedDev !== fileCheck.lstatDev || expectedIno !== fileCheck.lstatIno)
  ) {
    return {
      ok: false,
      error: `${label} was replaced on disk between inspection and open.`,
    };
  }
  const fileRead = readRegularFileSafeBounded({
    filePath: fileCheck.canonicalPath,
    maxBytes,
    minBytes: 1,
    label,
    expectedStat: fileCheck.lstatBigInt,
  });
  if (!fileRead.ok) {
    return { ok: false, error: fileRead.error };
  }
  let text: string;
  try {
    text = STRICT_UTF8_DECODER.decode(fileRead.buffer);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Target file "${filePath}" is not valid UTF-8: ${formatSafeUnknownError(err)}`,
    };
  }
  if (text.startsWith('\uFEFF')) {
    return {
      ok: false,
      error: `Target file "${filePath}" contains forbidden UTF-8 BOM.`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Target file "${filePath}" is not valid JSON: ${formatSafeUnknownError(err)}`,
    };
  }
  deepFreezeJsonTree(parsed);
  const sha256 = crypto.createHash('sha256').update(fileRead.buffer).digest('hex');
  const bytes = fileRead.buffer.byteLength;
  const token = Object.freeze({}) as PreReadJsonReleaseFileToken;
  PRE_READ_JSON_RELEASE_FILE_BINDINGS.set(
    token,
    Object.freeze({
      canonicalPath: fileCheck.canonicalPath,
      dev: fileRead.stat.dev,
      ino: fileRead.stat.ino,
      size: fileRead.stat.size,
      mtimeNs: fileRead.stat.mtimeNs,
      ctimeNs: fileRead.stat.ctimeNs,
      sha256,
      bytes,
      parsed,
    }),
  );
  return {
    ok: true,
    canonicalPath: fileCheck.canonicalPath,
    bytes,
    sha256,
    parsed,
    token,
  };
}

export interface VerifyReleaseReceiptOptions {
  readonly receiptPath: string;
  readonly bundleDir?: string | null;
  readonly screenshotsDir?: string | null;
  readonly requireScreenshots?: boolean;
  readonly requireFull?: boolean;
  readonly requireSmoke?: boolean;
  readonly maxReceiptBytes?: number;
  readonly maxArchiveUncompressedBytes?: number;
  readonly maxArchiveFileBytes?: number;
  readonly preVerifiedArchive?: PreVerifiedArchiveHint;
  readonly preReadReceipt?: PreReadJsonReleaseFileToken;
}

export interface PngHeaderInfo {
  readonly width: number;
  readonly height: number;
}

export interface VerifiedScreenshotRecord {
  readonly kind: ScreenshotKind;
  readonly filename: string;
  readonly resolvedPath: string;
  readonly expectedBytes: number;
  readonly actualBytes: number;
  readonly width: number;
  readonly height: number;
  readonly ok: boolean;
}

export interface ReceiptScreenshotsVerifySummary {
  readonly checked: boolean;
  readonly ok: boolean;
  readonly required: boolean;
  readonly resolvedDir: string | null;
  readonly declaredFilenames?: readonly string[];
  readonly files: readonly VerifiedScreenshotRecord[];
  readonly errors: readonly string[];
}

export interface ReceiptCheckSummary {
  readonly id:
    | 'receipt-file'
    | 'receipt-schema'
    | 'policy-gates'
    | 'archive'
    | 'provenance'
    | 'screenshots';
  readonly ok: boolean;
  readonly status: 'passed' | 'failed' | 'skipped';
  readonly summary: string;
  readonly errors: readonly string[];
}

export interface ReleaseReceiptVerifyReport {
  readonly ok: boolean;
  readonly resolutionMode: ReceiptVerificationMode;
  readonly receiptPath: string;
  readonly bundleDir: string | null;
  readonly receiptMode: 'fast' | 'full' | null;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly archivePath: string | null;
  readonly sha256FilePath: string | null;
  readonly archiveSha256: string | null;
  readonly aggregateSha256: string | null;
  readonly smokeIncluded: boolean;
  readonly archiveVerify: ReleaseVerifyReport | null;
  readonly screenshots: ReceiptScreenshotsVerifySummary;
  readonly checks: readonly ReceiptCheckSummary[];
  readonly durationMs: number;
  readonly errors: readonly string[];
}

interface ParsedReceiptStep {
  readonly id: ReceiptStageId;
  readonly label: string;
  readonly status: ReceiptStepStatus;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly errors: readonly string[];
}

interface ParsedReceiptPackSummary {
  readonly ok: boolean;
  readonly archiveSha256: string | null;
  readonly aggregateSha256: string | null;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly fileCount: number | null;
  readonly archiveBytes: number | null;
}

interface ParsedReceiptVerifyArchiveSummary {
  readonly ok: boolean;
  readonly budgetsOk: boolean | null;
  readonly archiveSha256: string | null;
  readonly aggregateSha256: string | null;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly fileCount: number | null;
  readonly archiveBytes: number | null;
}

interface ParsedReceiptPreflightSummary {
  readonly ok: boolean;
  readonly mode: 'fast' | 'full' | null;
  readonly buildSummaryOk: boolean | null;
  readonly buildSummaryReproducible: boolean | null;
  readonly buildSummaryBudgetsOk: boolean | null;
  readonly buildSummaryAggregateSha256: string | null;
}

interface ParsedReceiptDiffSummary {
  readonly ok: boolean;
  readonly headAggregateSha256: string | null;
}

interface ParsedReceiptScreenshotEntry {
  readonly kind: ScreenshotKind;
  readonly filename: string;
  readonly filePath: string;
  readonly bytes: number;
}

interface ParsedReceiptScreenshots {
  readonly passed: boolean;
  readonly outputDir: string;
  readonly files: readonly ParsedReceiptScreenshotEntry[];
}

interface ParsedReceiptSmokeArchive {
  readonly archiveSha256: string;
  readonly aggregateSha256: string | null;
  readonly fileCount: number | null;
}

interface ParsedReceiptSmoke {
  readonly ok: boolean;
  readonly archive: ParsedReceiptSmokeArchive | null;
  readonly rootPreviewOk: boolean | null;
  readonly screenshots: ParsedReceiptScreenshots | null;
}

interface ParsedReceiptDoctorSummary {
  readonly ok: boolean;
  readonly failedCount: number;
  readonly checkSmoke: boolean | null;
}

interface ParsedReceiptBudgetCeilingSummary {
  readonly ok: boolean;
  readonly maxBudgetPct: number | null;
  readonly evaluatedEntryCount: number | null;
  readonly peakUtilizationPct: number | null | undefined;
}

interface ParsedReceiptPayload {
  readonly ok: boolean | null;
  readonly mode: 'fast' | 'full' | null;
  readonly archivePath: string | null;
  readonly sha256FilePath: string | null;
  readonly archiveSha256: string | null;
  readonly aggregateSha256: string | null;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly stepsById: ReadonlyMap<ReceiptStageId, ParsedReceiptStep>;
  readonly doctor: ParsedReceiptDoctorSummary | null;
  readonly maxBudgetPct: number | null;
  readonly budgetCeiling: ParsedReceiptBudgetCeilingSummary | null;
  readonly preflight: ParsedReceiptPreflightSummary | null;
  readonly pack: ParsedReceiptPackSummary | null;
  readonly verifyArchive: ParsedReceiptVerifyArchiveSummary | null;
  readonly diff: ParsedReceiptDiffSummary | null;
  readonly smoke: ParsedReceiptSmoke | null;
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

function isLowerSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

const MAX_ELEMENT_DIAGNOSTIC_ERRORS = 64;

function isCleanNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !CONTROL_CHARS_RE.test(value);
}

function appendErrors(target: string[], source: readonly string[]): void {
  for (const err of source) {
    target.push(err);
  }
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

let cachedTrustedAncestorRoots: readonly string[] | null = null;

function getTrustedAncestorRoots(): readonly string[] {
  if (cachedTrustedAncestorRoots !== null) {
    return cachedTrustedAncestorRoots;
  }
  const rawRoots =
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
  cachedTrustedAncestorRoots = out;
  return out;
}

function findForbiddenSymlinkAncestor(
  targetPath: string,
): { readonly kind: 'ok' } | { readonly kind: 'symlink'; readonly ancestor: string } | { readonly kind: 'error'; readonly ancestor: string; readonly message: string } {
  const resolvedTarget = path.resolve(targetPath);
  const trustedRoots = getTrustedAncestorRoots();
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
      const msg = formatSafeUnknownError(err);
      return { kind: 'error', ancestor, message: msg };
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

function extractCrossPlatformBasename(rawPath: string): string | null {
  if (
    typeof rawPath !== 'string' ||
    rawPath.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawPath) ||
    rawPath.endsWith('/') ||
    rawPath.endsWith('\\')
  ) {
    return null;
  }
  const parts = rawPath.split(/[/\\]/);
  const last = parts[parts.length - 1];
  if (last === undefined || last.length === 0 || last === '.' || last === '..') {
    return null;
  }
  return last;
}

function assertRawFileNotDirPath(raw: string, label: string): void {
  const trimmed = raw.trim();
  if (raw.endsWith('/') || raw.endsWith('\\') || /(?:^|[/\\])\.\.?$/.test(trimmed)) {
    throw new Error(`Invalid ${label} "${raw}": must target a ".json" file, not a directory.`);
  }
}

function validateCliPathValue(raw: string, flag: string): string {
  if (
    raw.trim().length === 0 ||
    raw.trimStart().startsWith('-') ||
    CONTROL_CHARS_RE.test(raw)
  ) {
    throw new Error(`Option ${flag} requires a non-empty valid path.`);
  }
  return raw;
}

function assertValidCliWindowsPath(raw: string, flag: string): void {
  const err = validateWindowsPathSegments(raw, raw, flag);
  if (err !== null) {
    throw new Error(err);
  }
}

function resolveSafeVerifyReceiptCwd(rawCwd: unknown): string {
  if (!isCleanNonEmptyString(rawCwd)) {
    throw new Error(
      `Invalid cwd "${formatUntrustedValue(rawCwd)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertValidCliWindowsPath(rawCwd, 'cwd');
  const resolved = path.resolve(rawCwd);
  assertValidCliWindowsPath(resolved, 'cwd');
  return resolved;
}

export function parseVerifyReceiptCliArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
): VerifyReceiptCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedCwd = resolveSafeVerifyReceiptCwd(cwd);
  const resolveCheckedCliPath = (raw: string, flag: string): string => {
    assertValidCliWindowsPath(raw, flag);
    const resolved = path.resolve(resolvedCwd, raw);
    assertValidCliWindowsPath(resolved, flag);
    return resolved;
  };

  let receiptFromFlag: string | null = null;
  let sawReceiptFlag = false;
  let bundleDir: string | null = null;
  let sawBundleDir = false;
  let screenshotsDir: string | null = null;
  let sawScreenshotsDir = false;
  let requireScreenshots = false;
  let sawRequireScreenshots = false;
  let requireFull = false;
  let sawRequireFull = false;
  let requireSmoke = false;
  let sawRequireSmoke = false;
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
    if (
      next === undefined ||
      next.trim().length === 0 ||
      next.trimStart().startsWith('-') ||
      CONTROL_CHARS_RE.test(next)
    ) {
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
    } else if (arg === '--require-screenshots') {
      if (sawRequireScreenshots) {
        throw new Error('Duplicate --require-screenshots option.');
      }
      requireScreenshots = true;
      sawRequireScreenshots = true;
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
    } else if (arg === '--bundle-dir') {
      if (sawBundleDir) {
        throw new Error('Duplicate --bundle-dir option.');
      }
      const { raw, nextIdx } = consumePathArg('--bundle-dir', i);
      bundleDir = resolveCheckedCliPath(raw, '--bundle-dir');
      sawBundleDir = true;
      i = nextIdx;
    } else if (arg.startsWith('--bundle-dir=')) {
      if (sawBundleDir) {
        throw new Error('Duplicate --bundle-dir option.');
      }
      const raw = validateCliPathValue(arg.slice('--bundle-dir='.length), '--bundle-dir');
      bundleDir = resolveCheckedCliPath(raw, '--bundle-dir');
      sawBundleDir = true;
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

  if (positionals.length > 1) {
    throw new Error(`Unexpected extra positional argument: ${positionals[1] ?? ''}`);
  }

  let receiptPath: string | null = receiptFromFlag;
  if (positionals.length === 1) {
    const rawPos = positionals[0]!;
    if (receiptFromFlag !== null) {
      throw new Error(
        `Cannot specify both --receipt and positional receipt argument "${rawPos}".`,
      );
    }
    assertRawFileNotDirPath(rawPos, 'positional receipt path');
    receiptPath = resolveCheckedCliPath(rawPos, 'positional receipt path');
  }

  if (!help && receiptPath === null) {
    throw new Error(
      'Missing required receipt JSON path (--receipt <file.json> or positional <file.json>).',
    );
  }

  return {
    receiptPath,
    bundleDir,
    screenshotsDir,
    requireScreenshots,
    requireFull,
    requireSmoke,
    json,
    help,
  };
}

export function inspectPngHeaderBuffer(
  rawBuf: Buffer,
): { readonly ok: true; readonly info: PngHeaderInfo } | { readonly ok: false; readonly error: string } {
  const buf = toSafeBufferView(rawBuf);
  if (buf === null) {
    return {
      ok: false,
      error: `Invalid PNG buffer "${formatUntrustedValue(rawBuf)}" (expected Buffer).`,
    };
  }
  if (buf.byteLength < PNG_HEADER_BYTES) {
    return {
      ok: false,
      error: `PNG file is truncated (${buf.byteLength} bytes; minimum valid PNG+IHDR header is ${PNG_HEADER_BYTES} bytes).`,
    };
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return {
      ok: false,
      error: 'File does not begin with a valid 8-byte PNG signature.',
    };
  }
  const ihdrLen = buf.readUInt32BE(8);
  if (ihdrLen !== PNG_IHDR_DATA_LENGTH) {
    return {
      ok: false,
      error: `Invalid PNG IHDR chunk length ${ihdrLen} (expected ${PNG_IHDR_DATA_LENGTH}).`,
    };
  }
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR') {
    return {
      ok: false,
      error: `Invalid PNG first chunk type "${ihdrType}" (expected "IHDR").`,
    };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (
    width < MIN_SCREENSHOT_WIDTH ||
    height < MIN_SCREENSHOT_HEIGHT ||
    width > PNG_MAX_DIMENSION ||
    height > PNG_MAX_DIMENSION
  ) {
    return {
      ok: false,
      error: `PNG dimensions ${width}x${height} fail minimum requirement (>= ${MIN_SCREENSHOT_WIDTH}x${MIN_SCREENSHOT_HEIGHT}).`,
    };
  }
  const bitDepth = buf[24]!;
  const colorType = buf[25]!;
  const compression = buf[26]!;
  const filter = buf[27]!;
  const interlace = buf[28]!;
  const allowedDepths = VALID_PNG_BIT_DEPTHS_BY_COLOR_TYPE[colorType];
  if (allowedDepths === undefined) {
    return {
      ok: false,
      error: `Invalid PNG IHDR color type ${colorType}.`,
    };
  }
  if (!allowedDepths.includes(bitDepth)) {
    return {
      ok: false,
      error: `Invalid PNG IHDR bit depth ${bitDepth} for color type ${colorType}.`,
    };
  }
  if (compression !== 0) {
    return {
      ok: false,
      error: `Invalid PNG IHDR compression method ${compression} (expected 0).`,
    };
  }
  if (filter !== 0) {
    return {
      ok: false,
      error: `Invalid PNG IHDR filter method ${filter} (expected 0).`,
    };
  }
  if (interlace !== 0 && interlace !== 1) {
    return {
      ok: false,
      error: `Invalid PNG IHDR interlace method ${interlace} (expected 0 or 1).`,
    };
  }
  const expectedCrc = zlib.crc32(buf.subarray(12, 29));
  const actualCrc = buf.readUInt32BE(29);
  if (actualCrc !== expectedCrc) {
    return {
      ok: false,
      error: `Invalid PNG IHDR CRC-32 checksum (expected 0x${expectedCrc.toString(16).padStart(8, '0')}, got 0x${actualCrc.toString(16).padStart(8, '0')}).`,
    };
  }
  return {
    ok: true,
    info: { width, height },
  };
}

function validateRegularDirectory(
  rawDir: string,
  label: string,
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

  const ancestorCheck = findForbiddenSymlinkAncestor(resolved);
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
    const msg = formatSafeUnknownError(err);
    return { ok: false, error: `${label} "${resolved}" cannot be inspected: ${msg}` };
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
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      error: `Failed to resolve canonical path for ${label} "${resolved}": ${msg}`,
    };
  }

  const canonicalWinErr = validateWindowsPathSegments(canonicalDir, rawDir, label);
  if (canonicalWinErr !== null) {
    return { ok: false, error: canonicalWinErr };
  }

  return { ok: true, canonicalDir };
}

function containsParentTraversalSegment(rawPath: string): boolean {
  return /(?:^|[/\\]|^[A-Za-z]:)\.\.(?:[/\\]|$)/.test(rawPath);
}

function validateRegularNonSymlinkFile(
  filePath: string,
  label: string,
  expectedParentCanonicalDir: string | null,
):
  | {
      readonly ok: true;
      readonly canonicalPath: string;
      readonly size: number;
      readonly lstatDev: bigint;
      readonly lstatIno: bigint;
      readonly lstatMtimeNs: bigint;
      readonly lstatCtimeNs: bigint;
      readonly lstatBigInt: fs.BigIntStats;
    }
  | { readonly ok: false; readonly error: string } {
  const rawWinErr = validateWindowsPathSegments(filePath, filePath, label);
  if (rawWinErr !== null) {
    return { ok: false, error: rawWinErr };
  }
  const resolved = path.resolve(filePath);
  const winErr = validateWindowsPathSegments(resolved, filePath, label);
  if (winErr !== null) {
    return { ok: false, error: winErr };
  }

  const ancestorCheck = findForbiddenSymlinkAncestor(resolved);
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
    const msg = formatSafeUnknownError(err);
    return { ok: false, error: `${label} "${resolved}" cannot be inspected: ${msg}` };
  }

  if (bigStat.isSymbolicLink()) {
    return { ok: false, error: `${label} "${resolved}" must not be a symbolic link.` };
  }
  if (!bigStat.isFile()) {
    return { ok: false, error: `${label} "${resolved}" must be a regular file.` };
  }
  const size = Number(bigStat.size);
  if (!Number.isSafeInteger(size) || size < 0) {
    return {
      ok: false,
      error: `${label} "${resolved}" has unsupported byte size ${bigStat.size.toString()}.`,
    };
  }

  let canonicalPath: string;
  try {
    canonicalPath = resolveStrictRealpath(resolved);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      error: `Failed to resolve canonical path for ${label} "${resolved}": ${msg}`,
    };
  }

  if (expectedParentCanonicalDir !== null && !isStrictSubpath(expectedParentCanonicalDir, canonicalPath)) {
    return {
      ok: false,
      error: `${label} "${resolved}" escapes expected directory "${expectedParentCanonicalDir}".`,
    };
  }

  return {
    ok: true,
    canonicalPath,
    size,
    lstatDev: bigStat.dev,
    lstatIno: bigStat.ino,
    lstatMtimeNs: bigStat.mtimeNs,
    lstatCtimeNs: bigStat.ctimeNs,
    lstatBigInt: bigStat,
  };
}

function readReceiptJsonFile(
  rawReceiptPath: string,
  maxReceiptBytes: number,
  rawPreReadReceipt?: unknown,
):
  | {
      readonly ok: true;
      readonly canonicalReceiptPath: string;
      readonly parsed: unknown;
      readonly receiptSha256: string;
      readonly receiptBytes: number;
    }
  | {
      readonly ok: false;
      readonly resolvedPath: string;
      readonly errors: readonly string[];
      readonly receiptSha256: string | null;
      readonly receiptBytes: number | null;
    } {
  const errors: string[] = [];
  if (!isCleanNonEmptyString(rawReceiptPath)) {
    return {
      ok: false,
      resolvedPath: formatUntrustedValue(rawReceiptPath),
      errors: ['Receipt path must be a non-empty valid ".json" file path.'],
      receiptSha256: null,
      receiptBytes: null,
    };
  }

  const trimmed = rawReceiptPath.trim();
  if (
    rawReceiptPath.endsWith('/') ||
    rawReceiptPath.endsWith('\\') ||
    /(?:^|[/\\])\.\.?$/.test(trimmed)
  ) {
    return {
      ok: false,
      resolvedPath: path.resolve(rawReceiptPath),
      errors: [`Receipt path "${rawReceiptPath}" must target a ".json" file, not a directory.`],
      receiptSha256: null,
      receiptBytes: null,
    };
  }

  const rawWinErr = validateWindowsPathSegments(rawReceiptPath, rawReceiptPath, 'receipt file');
  if (rawWinErr !== null) {
    return {
      ok: false,
      resolvedPath: rawReceiptPath,
      errors: [rawWinErr],
      receiptSha256: null,
      receiptBytes: null,
    };
  }

  const resolvedPath = path.resolve(rawReceiptPath);
  const resolvedWinErr = validateWindowsPathSegments(resolvedPath, rawReceiptPath, 'receipt file');
  if (resolvedWinErr !== null) {
    return { ok: false, resolvedPath, errors: [resolvedWinErr], receiptSha256: null, receiptBytes: null };
  }

  const basename = path.basename(resolvedPath);
  if (!isCleanFilenameWithExt(basename, '.json')) {
    errors.push(
      `Invalid receipt filename "${basename}": must be a clean filename ending with ".json".`,
    );
  }

  const fileCheck = validateRegularNonSymlinkFile(resolvedPath, 'Receipt file', null);
  if (!fileCheck.ok) {
    errors.push(fileCheck.error);
    return { ok: false, resolvedPath, errors, receiptSha256: null, receiptBytes: null };
  }

  if (fileCheck.size <= 0) {
    errors.push(`Receipt file "${fileCheck.canonicalPath}" is empty.`);
    return {
      ok: false,
      resolvedPath: fileCheck.canonicalPath,
      errors,
      receiptSha256: null,
      receiptBytes: null,
    };
  }
  if (fileCheck.size > maxReceiptBytes) {
    errors.push(
      `Receipt file "${fileCheck.canonicalPath}" (${fileCheck.size} B) exceeds maximum allowed size (${maxReceiptBytes} B).`,
    );
    return {
      ok: false,
      resolvedPath: fileCheck.canonicalPath,
      errors,
      receiptSha256: null,
      receiptBytes: null,
    };
  }

  if (errors.length > 0) {
    return {
      ok: false,
      resolvedPath: fileCheck.canonicalPath,
      errors,
      receiptSha256: null,
      receiptBytes: null,
    };
  }

  if (
    rawPreReadReceipt !== undefined &&
    rawPreReadReceipt !== null &&
    typeof rawPreReadReceipt === 'object'
  ) {
    const bound = PRE_READ_JSON_RELEASE_FILE_BINDINGS.get(rawPreReadReceipt);
    if (
      bound !== undefined &&
      bound.bytes > 0 &&
      bound.bytes <= maxReceiptBytes &&
      bound.ino !== 0n &&
      fileCheck.lstatIno !== 0n &&
      pathsEqual(bound.canonicalPath, fileCheck.canonicalPath) &&
      bound.dev === fileCheck.lstatDev &&
      bound.ino === fileCheck.lstatIno &&
      bound.size === BigInt(fileCheck.size) &&
      bound.mtimeNs === fileCheck.lstatMtimeNs &&
      bound.ctimeNs === fileCheck.lstatCtimeNs
    ) {
      return {
        ok: true,
        canonicalReceiptPath: bound.canonicalPath,
        parsed: bound.parsed,
        receiptSha256: bound.sha256,
        receiptBytes: bound.bytes,
      };
    }
  }

  let fd: number | null = null;
  let rawBytes: Buffer;
  try {
    fd = fs.openSync(fileCheck.canonicalPath, OPEN_READONLY_NOFOLLOW);
    const fdStat = fs.fstatSync(fd, { bigint: true });
    if (!fdStat.isFile()) {
      return {
        ok: false,
        resolvedPath: fileCheck.canonicalPath,
        errors: [`Receipt file "${fileCheck.canonicalPath}" is no longer a regular file.`],
        receiptSha256: null,
        receiptBytes: null,
      };
    }
    if (
      fileCheck.lstatIno !== 0n &&
      fdStat.ino !== 0n &&
      (fdStat.dev !== fileCheck.lstatDev || fdStat.ino !== fileCheck.lstatIno)
    ) {
      return {
        ok: false,
        resolvedPath: fileCheck.canonicalPath,
        errors: [
          `Receipt file "${fileCheck.canonicalPath}" was replaced on disk between inspection and open.`,
        ],
        receiptSha256: null,
        receiptBytes: null,
      };
    }
    const fdSize = Number(fdStat.size);
    if (!Number.isSafeInteger(fdSize) || fdSize <= 0 || fdSize > maxReceiptBytes) {
      return {
        ok: false,
        resolvedPath: fileCheck.canonicalPath,
        errors: [
          `Receipt file "${fileCheck.canonicalPath}" size (${fdStat.size.toString()} B) is outside allowed bounds (1..${maxReceiptBytes} B).`,
        ],
        receiptSha256: null,
        receiptBytes: null,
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
    if (totalRead > maxReceiptBytes) {
      return {
        ok: false,
        resolvedPath: fileCheck.canonicalPath,
        errors: [
          `Receipt file "${fileCheck.canonicalPath}" grew past maximum allowed size (${maxReceiptBytes} B) during read.`,
        ],
        receiptSha256: null,
        receiptBytes: null,
      };
    }
    if (totalRead !== fdSize) {
      return {
        ok: false,
        resolvedPath: fileCheck.canonicalPath,
        errors: [
          `Receipt file "${fileCheck.canonicalPath}" size changed during read (expected ${fdSize} B, read ${totalRead} B).`,
        ],
        receiptSha256: null,
        receiptBytes: null,
      };
    }
    rawBytes = readBuf.subarray(0, totalRead);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      resolvedPath: fileCheck.canonicalPath,
      errors: [`Failed to read receipt file "${fileCheck.canonicalPath}": ${msg}`],
      receiptSha256: null,
      receiptBytes: null,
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

  const receiptSha256 = crypto.createHash('sha256').update(rawBytes).digest('hex');
  const receiptBytes = rawBytes.byteLength;

  let text: string;
  try {
    text = STRICT_UTF8_DECODER.decode(rawBytes);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      resolvedPath: fileCheck.canonicalPath,
      errors: [`Receipt file "${fileCheck.canonicalPath}" is not valid UTF-8: ${msg}`],
      receiptSha256,
      receiptBytes,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      resolvedPath: fileCheck.canonicalPath,
      errors: [`Receipt file "${fileCheck.canonicalPath}" contains invalid JSON: ${msg}`],
      receiptSha256,
      receiptBytes,
    };
  }

  return {
    ok: true,
    canonicalReceiptPath: fileCheck.canonicalPath,
    parsed,
    receiptSha256,
    receiptBytes,
  };
}

function validateNullableCleanStringField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  errors: string[],
): string | null {
  if (!hasOwn(obj, key)) {
    errors.push(`Receipt is missing required top-level field "${key}".`);
    return null;
  }
  const value = obj[key];
  if (value === null) {
    return null;
  }
  if (!isCleanNonEmptyString(value)) {
    errors.push(`Receipt field "${key}" must be a non-empty string or null.`);
    return null;
  }
  return value;
}

function parseAndValidateReceiptSchema(
  raw: unknown,
): { readonly parsed: ParsedReceiptPayload | null; readonly errors: readonly string[] } {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return {
      parsed: null,
      errors: ['Receipt JSON root must be a plain JSON object.'],
    };
  }

  let okValue: boolean | null = null;
  if (!hasOwn(raw, 'ok') || typeof raw['ok'] !== 'boolean') {
    errors.push('Receipt field "ok" must be a boolean.');
  } else {
    okValue = raw['ok'];
    if (okValue !== true) {
      errors.push('Receipt reports ok=false (release cut did not succeed).');
    }
  }

  let mode: 'fast' | 'full' | null = null;
  if (!hasOwn(raw, 'mode') || (raw['mode'] !== 'fast' && raw['mode'] !== 'full')) {
    errors.push('Receipt field "mode" must be "fast" or "full".');
  } else {
    mode = raw['mode'];
  }

  if (!hasOwn(raw, 'repoRoot') || !isCleanNonEmptyString(raw['repoRoot'])) {
    errors.push('Receipt field "repoRoot" must be a non-empty string.');
  }

  if (!hasOwn(raw, 'outDir') || !isCleanNonEmptyString(raw['outDir'])) {
    errors.push('Receipt field "outDir" must be a non-empty string.');
  }

  validateNullableCleanStringField(raw, 'releaseDir', errors);
  validateNullableCleanStringField(raw, 'outFile', errors);
  validateNullableCleanStringField(raw, 'reportOutPath', errors);

  let archivePath: string | null = null;
  if (!hasOwn(raw, 'archivePath')) {
    errors.push('Receipt is missing required top-level field "archivePath".');
  } else if (!isCleanNonEmptyString(raw['archivePath'])) {
    errors.push('Receipt field "archivePath" must be a non-empty string.');
  } else if (containsParentTraversalSegment(raw['archivePath'])) {
    errors.push('Receipt field "archivePath" must not contain ".." traversal segments.');
  } else {
    archivePath = raw['archivePath'];
  }

  let sha256FilePath: string | null = null;
  if (!hasOwn(raw, 'sha256FilePath')) {
    errors.push('Receipt is missing required top-level field "sha256FilePath".');
  } else if (!isCleanNonEmptyString(raw['sha256FilePath'])) {
    errors.push('Receipt field "sha256FilePath" must be a non-empty string.');
  } else if (containsParentTraversalSegment(raw['sha256FilePath'])) {
    errors.push('Receipt field "sha256FilePath" must not contain ".." traversal segments.');
  } else {
    sha256FilePath = raw['sha256FilePath'];
  }

  let archiveSha256: string | null = null;
  if (!hasOwn(raw, 'archiveSha256') || !isLowerSha256Hex(raw['archiveSha256'])) {
    errors.push('Receipt field "archiveSha256" must be a 64-character lowercase hex SHA-256 string.');
  } else {
    archiveSha256 = raw['archiveSha256'];
  }

  let aggregateSha256: string | null = null;
  if (!hasOwn(raw, 'aggregateSha256') || !isLowerSha256Hex(raw['aggregateSha256'])) {
    errors.push('Receipt field "aggregateSha256" must be a 64-character lowercase hex SHA-256 string.');
  } else {
    aggregateSha256 = raw['aggregateSha256'];
  }

  let packageName: string | null = null;
  if (!hasOwn(raw, 'packageName') || !isCleanNonEmptyString(raw['packageName'])) {
    errors.push('Receipt field "packageName" must be a non-empty string.');
  } else {
    packageName = raw['packageName'];
  }

  let packageVersion: string | null = null;
  if (!hasOwn(raw, 'packageVersion') || !isCleanNonEmptyString(raw['packageVersion'])) {
    errors.push('Receipt field "packageVersion" must be a non-empty string.');
  } else {
    packageVersion = raw['packageVersion'];
  }

  if (
    !hasOwn(raw, 'wallDurationMs') ||
    typeof raw['wallDurationMs'] !== 'number' ||
    !Number.isFinite(raw['wallDurationMs']) ||
    raw['wallDurationMs'] < 0
  ) {
    errors.push('Receipt field "wallDurationMs" must be a finite non-negative number.');
  }

  if (!hasOwn(raw, 'failureReasons') || !isSafeArray(raw['failureReasons'])) {
    errors.push('Receipt field "failureReasons" must be an array of strings.');
  } else {
    const rawReasons: readonly unknown[] = raw['failureReasons'];
    let nonStringReasonCount = 0;
    for (let i = 0; i < rawReasons.length; i += 1) {
      if (typeof rawReasons[i] !== 'string') {
        nonStringReasonCount += 1;
        if (nonStringReasonCount <= MAX_ELEMENT_DIAGNOSTIC_ERRORS) {
          errors.push(`Receipt field "failureReasons[${i}]" must be a string.`);
        }
      }
    }
    if (nonStringReasonCount > MAX_ELEMENT_DIAGNOSTIC_ERRORS) {
      errors.push(
        `Receipt field "failureReasons" has ${nonStringReasonCount - MAX_ELEMENT_DIAGNOSTIC_ERRORS} additional non-string entry(ies).`,
      );
    }
    if (nonStringReasonCount === 0 && rawReasons.length > 0) {
      errors.push(`Receipt records ${rawReasons.length} failure reason(s); expected 0.`);
    }
  }

  const stepsById = new Map<ReceiptStageId, ParsedReceiptStep>();
  if (!hasOwn(raw, 'steps') || !isSafeArray(raw['steps'])) {
    errors.push('Receipt field "steps" must be an array of CutStepRecord objects.');
  } else {
    const rawSteps: readonly unknown[] = raw['steps'];
    let stepDiagCount = 0;
    let suppressedStepDiags = 0;
    const pushStepDiag = (msg: string): void => {
      if (stepDiagCount < MAX_ELEMENT_DIAGNOSTIC_ERRORS) {
        errors.push(msg);
        stepDiagCount += 1;
      } else {
        suppressedStepDiags += 1;
      }
    };

    for (let idx = 0; idx < rawSteps.length; idx += 1) {
      const item = rawSteps[idx];
      if (!isPlainObject(item)) {
        pushStepDiag(`Receipt steps[${idx}] must be a plain object.`);
        continue;
      }
      const rawId = item['id'];
      const rawLabel = item['label'];
      const rawStatus = item['status'];
      const rawOk = item['ok'];
      const rawDurationMs = item['durationMs'];
      const rawSummary = item['summary'];
      const rawStepErrors = item['errors'];

      let stepValid = true;
      if (typeof rawId !== 'string' || !VALID_RECEIPT_STAGES.has(rawId)) {
        pushStepDiag(`Receipt steps[${idx}].id "${formatUntrustedValue(rawId)}" is invalid.`);
        stepValid = false;
      }
      if (!isCleanNonEmptyString(rawLabel)) {
        pushStepDiag(`Receipt steps[${idx}].label must be a non-empty string.`);
        stepValid = false;
      }
      if (typeof rawStatus !== 'string' || !VALID_STEP_STATUSES.has(rawStatus)) {
        pushStepDiag(`Receipt steps[${idx}].status "${formatUntrustedValue(rawStatus)}" is invalid.`);
        stepValid = false;
      }
      if (typeof rawOk !== 'boolean') {
        pushStepDiag(`Receipt steps[${idx}].ok must be a boolean.`);
        stepValid = false;
      }
      if (
        typeof rawDurationMs !== 'number' ||
        !Number.isFinite(rawDurationMs) ||
        rawDurationMs < 0
      ) {
        pushStepDiag(`Receipt steps[${idx}].durationMs must be a finite non-negative number.`);
        stepValid = false;
      }
      if (typeof rawSummary !== 'string' || CONTROL_CHARS_RE.test(rawSummary)) {
        pushStepDiag(`Receipt steps[${idx}].summary must be a valid string.`);
        stepValid = false;
      }
      const stepErrorList: string[] = [];
      let totalStepErrorCount = 0;
      if (!isSafeArray(rawStepErrors)) {
        pushStepDiag(`Receipt steps[${idx}].errors must be an array of strings.`);
        stepValid = false;
      } else {
        totalStepErrorCount = rawStepErrors.length;
        for (let eIdx = 0; eIdx < rawStepErrors.length; eIdx += 1) {
          if (typeof rawStepErrors[eIdx] !== 'string') {
            pushStepDiag(`Receipt steps[${idx}].errors[${eIdx}] must be a string.`);
            stepValid = false;
          } else if (stepErrorList.length < MAX_ELEMENT_DIAGNOSTIC_ERRORS) {
            stepErrorList.push(rawStepErrors[eIdx] as string);
          }
        }
      }

      if (!stepValid) {
        continue;
      }

      const stageId = rawId as ReceiptStageId;
      const status = rawStatus as ReceiptStepStatus;
      const okFlag = rawOk as boolean;
      if (stepsById.has(stageId)) {
        pushStepDiag(`Receipt steps contains duplicate stage "${stageId}".`);
        continue;
      }

      const stepRecord: ParsedReceiptStep = {
        id: stageId,
        label: rawLabel as string,
        status,
        ok: okFlag,
        durationMs: rawDurationMs as number,
        summary: rawSummary as string,
        errors: stepErrorList,
      };
      stepsById.set(stageId, stepRecord);

      if (status === 'passed' && (!okFlag || totalStepErrorCount > 0)) {
        errors.push(
          `Receipt stage "${stageId}" has status="passed" but ok=${String(okFlag)} and ${totalStepErrorCount} error(s).`,
        );
      } else if (status === 'failed') {
        errors.push(`Receipt stage "${stageId}" failed (${stepRecord.summary}).`);
      } else if (status === 'skipped' && (!okFlag || totalStepErrorCount > 0)) {
        errors.push(
          `Receipt stage "${stageId}" has status="skipped" but ok=${String(okFlag)} and ${totalStepErrorCount} error(s).`,
        );
      }
    }

    if (suppressedStepDiags > 0) {
      errors.push(
        `Receipt field "steps" has ${suppressedStepDiags} additional invalid entry/diagnostic(s).`,
      );
    }

    for (const reqStage of REQUIRED_RECEIPT_STAGES) {
      const step = stepsById.get(reqStage);
      if (step === undefined) {
        errors.push(`Receipt is missing required stage "${reqStage}" in steps[].`);
      } else if (step.status !== 'passed' || step.ok !== true) {
        errors.push(
          `Receipt required stage "${reqStage}" did not pass (status=${step.status}, ok=${String(step.ok)}).`,
        );
      }
    }
  }

  let preflightSummary: ParsedReceiptPreflightSummary | null = null;
  if (hasOwn(raw, 'preflight') && raw['preflight'] !== undefined) {
    const pre = raw['preflight'];
    if (!isPlainObject(pre)) {
      errors.push(
        'Receipt field "preflight" must be a non-null object when present (required stage "preflight" passed).',
      );
    } else {
      const preOk = typeof pre['ok'] === 'boolean' ? pre['ok'] : false;
      if (typeof pre['ok'] !== 'boolean') {
        errors.push('Receipt preflight.ok must be a boolean.');
      } else if (!preOk) {
        errors.push('Receipt preflight.ok is false.');
      }
      if (hasOwn(pre, 'failureReasons') && pre['failureReasons'] !== undefined) {
        if (!isSafeArray(pre['failureReasons'])) {
          errors.push('Receipt preflight.failureReasons must be an array.');
        } else if (pre['failureReasons'].length > 0) {
          errors.push(
            `Receipt preflight.failureReasons must be empty (found ${pre['failureReasons'].length} reason(s)).`,
          );
        }
      }
      let preMode: 'fast' | 'full' | null = null;
      if (!hasOwn(pre, 'mode') || (pre['mode'] !== 'fast' && pre['mode'] !== 'full')) {
        errors.push('Receipt preflight.mode must be "fast" or "full".');
      } else {
        preMode = pre['mode'];
        if (mode !== null && preMode !== mode) {
          errors.push(
            `Receipt preflight.mode ("${preMode}") does not match top-level receipt mode ("${mode}").`,
          );
        }
      }
      let bsOk: boolean | null = null;
      let bsRepro: boolean | null = null;
      let bsBudgets: boolean | null = null;
      let bsAggSha: string | null = null;
      if (!hasOwn(pre, 'buildSummary') || !isPlainObject(pre['buildSummary'])) {
        errors.push('Receipt preflight.buildSummary must be a non-null object.');
      } else {
        const bs = pre['buildSummary'];
        if (typeof bs['ok'] === 'boolean') {
          bsOk = bs['ok'];
          if (!bsOk) {
            errors.push('Receipt preflight.buildSummary.ok is false.');
          }
        } else {
          errors.push('Receipt preflight.buildSummary.ok must be a boolean.');
        }
        if (typeof bs['reproducible'] === 'boolean') {
          bsRepro = bs['reproducible'];
          if (!bsRepro) {
            errors.push('Receipt preflight.buildSummary.reproducible is false.');
          }
        } else {
          errors.push('Receipt preflight.buildSummary.reproducible must be true (boolean).');
        }
        if (typeof bs['budgetsOk'] === 'boolean') {
          bsBudgets = bs['budgetsOk'];
          if (!bsBudgets) {
            errors.push('Receipt preflight.buildSummary.budgetsOk is false.');
          }
        } else {
          errors.push('Receipt preflight.buildSummary.budgetsOk must be true (boolean).');
        }
        if (isLowerSha256Hex(bs['aggregateSha256'])) {
          bsAggSha = bs['aggregateSha256'];
        } else {
          errors.push(
            'Receipt preflight.buildSummary.aggregateSha256 must be a 64-character lowercase hex string.',
          );
        }
      }
      preflightSummary = {
        ok: preOk,
        mode: preMode,
        buildSummaryOk: bsOk,
        buildSummaryReproducible: bsRepro,
        buildSummaryBudgetsOk: bsBudgets,
        buildSummaryAggregateSha256: bsAggSha,
      };
    }
  }

  let packSummary: ParsedReceiptPackSummary | null = null;
  if (hasOwn(raw, 'pack') && raw['pack'] !== undefined) {
    const p = raw['pack'];
    if (!isPlainObject(p)) {
      errors.push(
        'Receipt field "pack" must be a non-null object when present (required stage "pack" passed).',
      );
    } else {
      const pOk = typeof p['ok'] === 'boolean' ? p['ok'] : false;
      if (typeof p['ok'] !== 'boolean') {
        errors.push('Receipt pack.ok must be a boolean.');
      } else if (!pOk) {
        errors.push('Receipt pack.ok is false.');
      }
      if (hasOwn(p, 'errors') && p['errors'] !== undefined) {
        if (!isSafeArray(p['errors'])) {
          errors.push('Receipt pack.errors must be an array.');
        } else if (p['errors'].length > 0) {
          errors.push(`Receipt pack.errors must be empty (found ${p['errors'].length} error(s)).`);
        }
      }

      let pArchiveSha: string | null = null;
      if (hasOwn(p, 'archiveSha256')) {
        if (isLowerSha256Hex(p['archiveSha256'])) {
          pArchiveSha = p['archiveSha256'];
        } else {
          errors.push('Receipt pack.archiveSha256 must be a 64-character lowercase hex string.');
        }
      } else {
        errors.push('Receipt pack object is missing required field "archiveSha256".');
      }

      let pAggSha: string | null = null;
      if (hasOwn(p, 'aggregateSha256')) {
        if (isLowerSha256Hex(p['aggregateSha256'])) {
          pAggSha = p['aggregateSha256'];
        } else {
          errors.push('Receipt pack.aggregateSha256 must be a 64-character lowercase hex string.');
        }
      } else {
        errors.push('Receipt pack object is missing required field "aggregateSha256".');
      }

      let pPkgName: string | null = null;
      if (hasOwn(p, 'packageName')) {
        if (isCleanNonEmptyString(p['packageName'])) {
          pPkgName = p['packageName'];
        } else {
          errors.push('Receipt pack.packageName must be a non-empty string.');
        }
      } else {
        errors.push('Receipt pack object is missing required field "packageName".');
      }

      let pPkgVer: string | null = null;
      if (hasOwn(p, 'packageVersion')) {
        if (isCleanNonEmptyString(p['packageVersion'])) {
          pPkgVer = p['packageVersion'];
        } else {
          errors.push('Receipt pack.packageVersion must be a non-empty string.');
        }
      } else {
        errors.push('Receipt pack object is missing required field "packageVersion".');
      }

      let pFileCount: number | null = null;
      if (hasOwn(p, 'fileCount')) {
        if (typeof p['fileCount'] === 'number' && Number.isSafeInteger(p['fileCount']) && p['fileCount'] > 0) {
          pFileCount = p['fileCount'];
        } else {
          errors.push('Receipt pack.fileCount must be a positive safe integer.');
        }
      } else {
        errors.push('Receipt pack object is missing required field "fileCount".');
      }

      let pArchiveBytes: number | null = null;
      if (hasOwn(p, 'archiveBytes')) {
        if (
          typeof p['archiveBytes'] === 'number' &&
          Number.isSafeInteger(p['archiveBytes']) &&
          p['archiveBytes'] > 0
        ) {
          pArchiveBytes = p['archiveBytes'];
        } else {
          errors.push('Receipt pack.archiveBytes must be a positive safe integer.');
        }
      } else {
        errors.push('Receipt pack object is missing required field "archiveBytes".');
      }

      packSummary = {
        ok: pOk,
        archiveSha256: pArchiveSha,
        aggregateSha256: pAggSha,
        packageName: pPkgName,
        packageVersion: pPkgVer,
        fileCount: pFileCount,
        archiveBytes: pArchiveBytes,
      };
    }
  }

  let verifyArchiveSummary: ParsedReceiptVerifyArchiveSummary | null = null;
  if (hasOwn(raw, 'verifyArchive') && raw['verifyArchive'] !== undefined) {
    const va = raw['verifyArchive'];
    if (!isPlainObject(va)) {
      errors.push(
        'Receipt field "verifyArchive" must be a non-null object when present (required stage "verify-archive" passed).',
      );
    } else {
      const vaOk = typeof va['ok'] === 'boolean' ? va['ok'] : false;
      if (typeof va['ok'] !== 'boolean') {
        errors.push('Receipt verifyArchive.ok must be a boolean.');
      } else if (!vaOk) {
        errors.push('Receipt verifyArchive.ok is false.');
      }
      if (hasOwn(va, 'errors') && va['errors'] !== undefined) {
        if (!isSafeArray(va['errors'])) {
          errors.push('Receipt verifyArchive.errors must be an array.');
        } else if (va['errors'].length > 0) {
          errors.push(
            `Receipt verifyArchive.errors must be empty (found ${va['errors'].length} error(s)).`,
          );
        }
      }

      let vaBudgetsOk: boolean | null = null;
      if (hasOwn(va, 'budgetsOk')) {
        if (typeof va['budgetsOk'] === 'boolean') {
          vaBudgetsOk = va['budgetsOk'];
          if (!vaBudgetsOk) {
            errors.push('Receipt verifyArchive.budgetsOk is false.');
          }
        } else {
          errors.push('Receipt verifyArchive.budgetsOk must be a boolean.');
        }
      } else {
        errors.push('Receipt verifyArchive object is missing required field "budgetsOk".');
      }

      let vaArchiveSha: string | null = null;
      if (hasOwn(va, 'archiveSha256')) {
        if (isLowerSha256Hex(va['archiveSha256'])) {
          vaArchiveSha = va['archiveSha256'];
        } else {
          errors.push('Receipt verifyArchive.archiveSha256 must be a 64-character lowercase hex string.');
        }
      } else {
        errors.push('Receipt verifyArchive object is missing required field "archiveSha256".');
      }

      let vaAggSha: string | null = null;
      if (hasOwn(va, 'aggregateSha256')) {
        if (isLowerSha256Hex(va['aggregateSha256'])) {
          vaAggSha = va['aggregateSha256'];
        } else {
          errors.push(
            'Receipt verifyArchive.aggregateSha256 must be a 64-character lowercase hex string.',
          );
        }
      } else {
        errors.push('Receipt verifyArchive object is missing required field "aggregateSha256".');
      }

      let vaPkgName: string | null = null;
      if (hasOwn(va, 'packageName')) {
        if (isCleanNonEmptyString(va['packageName'])) {
          vaPkgName = va['packageName'];
        } else {
          errors.push('Receipt verifyArchive.packageName must be a non-empty string.');
        }
      } else {
        errors.push('Receipt verifyArchive object is missing required field "packageName".');
      }

      let vaPkgVer: string | null = null;
      if (hasOwn(va, 'packageVersion')) {
        if (isCleanNonEmptyString(va['packageVersion'])) {
          vaPkgVer = va['packageVersion'];
        } else {
          errors.push('Receipt verifyArchive.packageVersion must be a non-empty string.');
        }
      } else {
        errors.push('Receipt verifyArchive object is missing required field "packageVersion".');
      }

      let vaFileCount: number | null = null;
      if (hasOwn(va, 'fileCount')) {
        if (
          typeof va['fileCount'] === 'number' &&
          Number.isSafeInteger(va['fileCount']) &&
          va['fileCount'] > 0
        ) {
          vaFileCount = va['fileCount'];
        } else {
          errors.push('Receipt verifyArchive.fileCount must be a positive safe integer.');
        }
      } else {
        errors.push('Receipt verifyArchive object is missing required field "fileCount".');
      }

      let vaArchiveBytes: number | null = null;
      if (hasOwn(va, 'archiveBytes')) {
        if (
          typeof va['archiveBytes'] === 'number' &&
          Number.isSafeInteger(va['archiveBytes']) &&
          va['archiveBytes'] > 0
        ) {
          vaArchiveBytes = va['archiveBytes'];
        } else {
          errors.push('Receipt verifyArchive.archiveBytes must be a positive safe integer.');
        }
      } else {
        errors.push('Receipt verifyArchive object is missing required field "archiveBytes".');
      }

      verifyArchiveSummary = {
        ok: vaOk,
        budgetsOk: vaBudgetsOk,
        archiveSha256: vaArchiveSha,
        aggregateSha256: vaAggSha,
        packageName: vaPkgName,
        packageVersion: vaPkgVer,
        fileCount: vaFileCount,
        archiveBytes: vaArchiveBytes,
      };
    }
  }

  let diffSummary: ParsedReceiptDiffSummary | null = null;
  if (hasOwn(raw, 'diff') && raw['diff'] !== null && raw['diff'] !== undefined) {
    const d = raw['diff'];
    if (!isPlainObject(d)) {
      errors.push('Receipt field "diff" must be an object or null.');
    } else {
      const dOk = typeof d['ok'] === 'boolean' ? d['ok'] : false;
      if (typeof d['ok'] !== 'boolean') {
        errors.push('Receipt diff.ok must be a boolean.');
      } else if (!dOk) {
        errors.push('Receipt diff.ok is false.');
      }
      let headAggSha: string | null = null;
      if (!hasOwn(d, 'head') || !isPlainObject(d['head'])) {
        errors.push('Receipt diff.head must be a non-null object.');
      } else if (isLowerSha256Hex(d['head']['aggregateSha256'])) {
        headAggSha = d['head']['aggregateSha256'];
      } else {
        errors.push('Receipt diff.head.aggregateSha256 must be a 64-character lowercase hex string.');
      }
      if (hasOwn(d, 'headBudgets') && d['headBudgets'] !== undefined) {
        if (!isPlainObject(d['headBudgets'])) {
          errors.push('Receipt diff.headBudgets must be an object.');
        } else if (d['headBudgets']['ok'] !== true) {
          errors.push('Receipt diff.headBudgets.ok must be true.');
        }
      }
      if (hasOwn(d, 'gates') && d['gates'] !== undefined) {
        if (!isPlainObject(d['gates'])) {
          errors.push('Receipt diff.gates must be an object.');
        } else {
          if (d['gates']['ok'] !== true) {
            errors.push('Receipt diff.gates.ok must be true.');
          }
          if (hasOwn(d['gates'], 'failures') && d['gates']['failures'] !== undefined) {
            if (!isSafeArray(d['gates']['failures'])) {
              errors.push('Receipt diff.gates.failures must be an array.');
            } else if (d['gates']['failures'].length > 0) {
              errors.push(
                `Receipt diff.gates.failures must be empty (found ${d['gates']['failures'].length} failure(s)).`,
              );
            }
          }
        }
      }
      diffSummary = {
        ok: dOk,
        headAggregateSha256: headAggSha,
      };
    }
  }

  let smokeSummary: ParsedReceiptSmoke | null = null;
  if (!hasOwn(raw, 'smoke')) {
    errors.push('Receipt is missing required top-level field "smoke".');
  } else if (raw['smoke'] !== null) {
    const s = raw['smoke'];
    if (!isPlainObject(s)) {
      errors.push('Receipt field "smoke" must be an object or null.');
    } else {
      const smokeOk = typeof s['ok'] === 'boolean' ? s['ok'] : false;
      if (typeof s['ok'] !== 'boolean') {
        errors.push('Receipt smoke.ok must be a boolean.');
      } else if (!smokeOk) {
        errors.push('Receipt smoke.ok is false.');
      }

      let smokeArchive: ParsedReceiptSmokeArchive | null = null;
      if (!hasOwn(s, 'archive') || !isPlainObject(s['archive'])) {
        errors.push('Receipt smoke.archive must be a non-null object binding smoke to the verified archive.');
      } else {
        const sa = s['archive'];
        const saArchiveSha = sa['archiveSha256'];
        const saAggSha = sa['aggregateSha256'];
        let saValid = true;
        if (!isLowerSha256Hex(saArchiveSha)) {
          errors.push(
            'Receipt smoke.archive.archiveSha256 must be a 64-character lowercase hex string.',
          );
          saValid = false;
        }
        let parsedSaAggSha: string | null = null;
        if (isLowerSha256Hex(saAggSha)) {
          parsedSaAggSha = saAggSha;
        } else {
          errors.push(
            'Receipt smoke.archive.aggregateSha256 must be a 64-character lowercase hex string.',
          );
          saValid = false;
        }

        let parsedSaFileCount: number | null = null;
        if (hasOwn(sa, 'fileCount') && sa['fileCount'] !== undefined) {
          if (
            typeof sa['fileCount'] === 'number' &&
            Number.isSafeInteger(sa['fileCount']) &&
            sa['fileCount'] > 0
          ) {
            parsedSaFileCount = sa['fileCount'];
          } else {
            errors.push('Receipt smoke.archive.fileCount must be a positive safe integer.');
            saValid = false;
          }
        }

        if (isLowerSha256Hex(saArchiveSha)) {
          smokeArchive = {
            archiveSha256: saArchiveSha,
            aggregateSha256: parsedSaAggSha,
            fileCount: parsedSaFileCount,
          };
        }
      }

      if (hasOwn(s, 'subpath') && s['subpath'] !== undefined) {
        if (!isPlainObject(s['subpath'])) {
          errors.push('Receipt smoke.subpath must be an object.');
        } else if (s['subpath']['ok'] !== true) {
          errors.push('Receipt smoke.subpath.ok must be true.');
        }
      }
      if (hasOwn(s, 'devParity') && s['devParity'] !== undefined && s['devParity'] !== null) {
        if (!isPlainObject(s['devParity'])) {
          errors.push('Receipt smoke.devParity must be an object or null.');
        } else if (s['devParity']['ok'] !== true) {
          errors.push('Receipt smoke.devParity.ok must be true when devParity is present.');
        }
      }
      if (hasOwn(s, 'failureReasons') && s['failureReasons'] !== undefined) {
        if (!isSafeArray(s['failureReasons'])) {
          errors.push('Receipt smoke.failureReasons must be an array.');
        } else if (s['failureReasons'].length > 0) {
          errors.push(
            `Receipt smoke.failureReasons must be empty (found ${s['failureReasons'].length} reason(s)).`,
          );
        }
      }

      let rootPreviewOk: boolean | null = null;
      let parsedScreenshots: ParsedReceiptScreenshots | null = null;
      if (!hasOwn(s, 'rootPreview') || !isPlainObject(s['rootPreview'])) {
        errors.push('Receipt smoke.rootPreview must be a non-null object.');
      } else {
        const rp = s['rootPreview'];
        if (typeof rp['ok'] === 'boolean') {
          rootPreviewOk = rp['ok'];
          if (!rootPreviewOk) {
            errors.push('Receipt smoke.rootPreview.ok is false.');
          }
        } else {
          errors.push('Receipt smoke.rootPreview.ok must be a boolean.');
        }

          if (
            hasOwn(rp, 'screenshots') &&
            rp['screenshots'] !== null &&
            rp['screenshots'] !== undefined
          ) {
            const sc = rp['screenshots'];
            if (!isPlainObject(sc)) {
              errors.push('Receipt smoke.rootPreview.screenshots must be an object or null.');
            } else {
              const scPassed = typeof sc['passed'] === 'boolean' ? sc['passed'] : false;
              if (typeof sc['passed'] !== 'boolean') {
                errors.push('Receipt smoke.rootPreview.screenshots.passed must be a boolean.');
              }
              let scOutputDir = '';
              if (!isCleanNonEmptyString(sc['outputDir'])) {
                errors.push(
                  'Receipt smoke.rootPreview.screenshots.outputDir must be a non-empty string.',
                );
              } else if (containsParentTraversalSegment(sc['outputDir'])) {
                errors.push(
                  'Receipt smoke.rootPreview.screenshots.outputDir must not contain ".." traversal segments.',
                );
              } else {
                scOutputDir = sc['outputDir'];
              }
              const parsedFiles: ParsedReceiptScreenshotEntry[] = [];
              if (!isSafeArray(sc['files'])) {
                errors.push('Receipt smoke.rootPreview.screenshots.files must be an array.');
              } else {
                const rawFiles: readonly unknown[] = sc['files'];
                let shotFileDiagCount = 0;
                let suppressedShotFileDiags = 0;
                const pushShotFileDiag = (msg: string): void => {
                  if (shotFileDiagCount < MAX_ELEMENT_DIAGNOSTIC_ERRORS) {
                    errors.push(msg);
                    shotFileDiagCount += 1;
                  } else {
                    suppressedShotFileDiags += 1;
                  }
                };
                for (let fIdx = 0; fIdx < rawFiles.length; fIdx += 1) {
                  const f = rawFiles[fIdx];
                  if (!isPlainObject(f)) {
                    pushShotFileDiag(
                      `Receipt smoke.rootPreview.screenshots.files[${fIdx}] must be a plain object.`,
                    );
                    continue;
                  }
                  const fKind = f['kind'];
                  const fFilename = f['filename'];
                  const fFilePath = f['filePath'];
                  const fBytes = f['bytes'];
                  let entryValid = true;
                  if (typeof fKind !== 'string' || !VALID_SCREENSHOT_KINDS.has(fKind)) {
                    pushShotFileDiag(
                      `Receipt smoke.rootPreview.screenshots.files[${fIdx}].kind "${formatUntrustedValue(fKind)}" is invalid (expected "explore", "battle", or "final").`,
                    );
                    entryValid = false;
                  }
                  if (!isCleanNonEmptyString(fFilename)) {
                    pushShotFileDiag(
                      `Receipt smoke.rootPreview.screenshots.files[${fIdx}].filename must be a non-empty string.`,
                    );
                    entryValid = false;
                  }
                  if (!isCleanNonEmptyString(fFilePath)) {
                    pushShotFileDiag(
                      `Receipt smoke.rootPreview.screenshots.files[${fIdx}].filePath must be a non-empty string.`,
                    );
                    entryValid = false;
                  } else if (containsParentTraversalSegment(fFilePath)) {
                    pushShotFileDiag(
                      `Receipt smoke.rootPreview.screenshots.files[${fIdx}].filePath must not contain ".." traversal segments.`,
                    );
                    entryValid = false;
                  }
                  if (typeof fBytes !== 'number' || !Number.isSafeInteger(fBytes) || fBytes <= 0) {
                    pushShotFileDiag(
                      `Receipt smoke.rootPreview.screenshots.files[${fIdx}].bytes must be a positive safe integer.`,
                    );
                    entryValid = false;
                  }
                  if (entryValid) {
                    parsedFiles.push({
                      kind: fKind as ScreenshotKind,
                      filename: fFilename as string,
                      filePath: fFilePath as string,
                      bytes: fBytes as number,
                    });
                  }
                }
                if (suppressedShotFileDiags > 0) {
                  errors.push(
                    `Receipt smoke.rootPreview.screenshots.files has ${suppressedShotFileDiags} additional invalid entry/diagnostic(s).`,
                  );
                }
              }
              parsedScreenshots = {
                passed: scPassed,
                outputDir: scOutputDir,
                files: parsedFiles,
              };
            }
          }
      }

      smokeSummary = {
        ok: smokeOk,
        archive: smokeArchive,
        rootPreviewOk,
        screenshots: parsedScreenshots,
      };
    }
  }

  let doctorSummary: ParsedReceiptDoctorSummary | null = null;
  if (hasOwn(raw, 'doctor') && raw['doctor'] !== null && raw['doctor'] !== undefined) {
    const doc = raw['doctor'];
    if (!isPlainObject(doc)) {
      errors.push('Receipt field "doctor" must be a plain object or null.');
    } else {
      const docOk = typeof doc['ok'] === 'boolean' ? doc['ok'] : false;
      if (typeof doc['ok'] !== 'boolean') {
        errors.push('Receipt doctor.ok must be a boolean.');
      } else if (!docOk) {
        errors.push('Receipt doctor.ok is false.');
      }
      let docFailedCount = 0;
      let docPassedCount: number | null = null;
      let docWarnedCount: number | null = null;
      let docSkippedCount: number | null = null;
      if (
        !hasOwn(doc, 'failedCount') ||
        typeof doc['failedCount'] !== 'number' ||
        !Number.isSafeInteger(doc['failedCount']) ||
        doc['failedCount'] < 0
      ) {
        errors.push('Receipt doctor.failedCount must be a non-negative safe integer.');
      } else {
        docFailedCount = doc['failedCount'];
        if (docFailedCount > 0) {
          errors.push(`Receipt doctor.failedCount is ${docFailedCount}; expected 0.`);
        }
      }
      for (const [countKey, setter] of [
        ['passedCount', (v: number) => { docPassedCount = v; }],
        ['warnedCount', (v: number) => { docWarnedCount = v; }],
        ['skippedCount', (v: number) => { docSkippedCount = v; }],
      ] as const) {
        if (
          !hasOwn(doc, countKey) ||
          typeof doc[countKey] !== 'number' ||
          !Number.isSafeInteger(doc[countKey]) ||
          doc[countKey] < 0
        ) {
          errors.push(`Receipt doctor.${countKey} must be a non-negative safe integer.`);
        } else {
          setter(doc[countKey]);
        }
      }
      if (!hasOwn(doc, 'requireCleanGit') || typeof doc['requireCleanGit'] !== 'boolean') {
        errors.push('Receipt doctor.requireCleanGit must be a boolean.');
      }
      if (hasOwn(doc, 'failureReasons') && doc['failureReasons'] !== undefined) {
        if (!isSafeArray(doc['failureReasons'])) {
          errors.push('Receipt doctor.failureReasons must be an array.');
        } else if (doc['failureReasons'].length > 0) {
          errors.push(
            `Receipt doctor.failureReasons must be empty (found ${doc['failureReasons'].length} reason(s)).`,
          );
        }
      }
      let docCheckSmoke: boolean | null = null;
      if (!hasOwn(doc, 'checkSmoke') || typeof doc['checkSmoke'] !== 'boolean') {
        errors.push('Receipt doctor.checkSmoke must be a boolean.');
      } else {
        docCheckSmoke = doc['checkSmoke'];
      }
      const rawDocSmokePort: unknown = hasOwn(doc, 'smokePort') ? doc['smokePort'] : undefined;
      if (
        rawDocSmokePort !== null &&
        (typeof rawDocSmokePort !== 'number' ||
          !Number.isSafeInteger(rawDocSmokePort) ||
          rawDocSmokePort < 1024 ||
          rawDocSmokePort > 65535)
      ) {
        errors.push(
          `Receipt doctor.smokePort "${formatUntrustedValue(rawDocSmokePort)}" must be null or an integer port in [1024, 65535].`,
        );
      } else if (docCheckSmoke === false && rawDocSmokePort !== null) {
        errors.push(
          `Receipt doctor.smokePort must be null when doctor.checkSmoke is false (got ${formatUntrustedValue(rawDocSmokePort)}).`,
        );
      } else if (docCheckSmoke === true && rawDocSmokePort === null) {
        errors.push('Receipt doctor.smokePort must be a valid port in [1024, 65535] when doctor.checkSmoke is true.');
      }
      if (!hasOwn(doc, 'checks') || !isSafeArray(doc['checks'])) {
        errors.push('Receipt doctor.checks must be a non-empty array.');
      } else if (doc['checks'].length === 0) {
        errors.push('Receipt doctor.checks must be a non-empty array.');
      } else {
        const validDocStatuses: ReadonlySet<string> = new Set([
          'passed',
          'warned',
          'failed',
          'skipped',
        ]);
        let docCheckErrors = 0;
        let suppressedDocCheckErrors = 0;
        let actualPassed = 0;
        let actualWarned = 0;
        let actualFailed = 0;
        let actualSkipped = 0;
        let allChecksStructurallyValid = true;
        const pushDocCheckErr = (msg: string): void => {
          allChecksStructurallyValid = false;
          if (docCheckErrors < MAX_ELEMENT_DIAGNOSTIC_ERRORS) {
            errors.push(msg);
            docCheckErrors += 1;
          } else {
            suppressedDocCheckErrors += 1;
          }
        };
        for (let ci = 0; ci < doc['checks'].length; ci += 1) {
          const cItem: unknown = doc['checks'][ci];
          if (!isPlainObject(cItem)) {
            pushDocCheckErr(`Receipt doctor.checks[${ci}] must be a plain object.`);
            continue;
          }
          const cId = cItem['id'];
          if (typeof cId !== 'string' || cId.length === 0) {
            pushDocCheckErr(`Receipt doctor.checks[${ci}].id must be a non-empty string.`);
          }
          const cOk = cItem['ok'];
          if (typeof cOk !== 'boolean') {
            pushDocCheckErr(`Receipt doctor.checks[${ci}].ok must be a boolean.`);
          } else if (!cOk) {
            pushDocCheckErr(`Receipt doctor.checks[${ci}] reported ok=false.`);
          }
          const cStatus = cItem['status'];
          if (typeof cStatus !== 'string' || !validDocStatuses.has(cStatus)) {
            pushDocCheckErr(
              `Receipt doctor.checks[${ci}].status "${formatUntrustedValue(cStatus)}" is invalid.`,
            );
          } else {
            if (cStatus === 'passed') {
              actualPassed += 1;
            } else if (cStatus === 'warned') {
              actualWarned += 1;
            } else if (cStatus === 'failed') {
              actualFailed += 1;
              pushDocCheckErr(`Receipt doctor.checks[${ci}] has status="failed".`);
            } else if (cStatus === 'skipped') {
              actualSkipped += 1;
            }
          }
        }
        if (suppressedDocCheckErrors > 0) {
          errors.push(
            `Receipt doctor.checks has ${suppressedDocCheckErrors} additional invalid entry/diagnostic(s).`,
          );
        }
        if (
          allChecksStructurallyValid &&
          docPassedCount !== null &&
          docWarnedCount !== null &&
          docSkippedCount !== null &&
          (docPassedCount !== actualPassed ||
            docWarnedCount !== actualWarned ||
            docFailedCount !== actualFailed ||
            docSkippedCount !== actualSkipped)
        ) {
          errors.push(
            `Receipt doctor check count mismatch: reported (passed=${docPassedCount}, warned=${docWarnedCount}, failed=${docFailedCount}, skipped=${docSkippedCount}) vs checks[] (passed=${actualPassed}, warned=${actualWarned}, failed=${actualFailed}, skipped=${actualSkipped}).`,
          );
        }
      }
      doctorSummary = { ok: docOk, failedCount: docFailedCount, checkSmoke: docCheckSmoke };
    }
  }

  let parsedMaxBudgetPct: number | null = null;
  if (hasOwn(raw, 'maxBudgetPct') && raw['maxBudgetPct'] !== null && raw['maxBudgetPct'] !== undefined) {
    try {
      parsedMaxBudgetPct = parseMaxBudgetPct(raw['maxBudgetPct'], 'receipt.maxBudgetPct', false);
    } catch (err: unknown) {
      errors.push(formatSafeUnknownError(err));
    }
  }

  let budgetCeilingSummary: ParsedReceiptBudgetCeilingSummary | null = null;
  if (
    hasOwn(raw, 'budgetCeiling') &&
    raw['budgetCeiling'] !== null &&
    raw['budgetCeiling'] !== undefined
  ) {
    const bc = raw['budgetCeiling'];
    if (!isPlainObject(bc)) {
      errors.push('Receipt field "budgetCeiling" must be a plain object or null.');
    } else {
      const bcOk = typeof bc['ok'] === 'boolean' ? bc['ok'] : false;
      if (typeof bc['ok'] !== 'boolean') {
        errors.push('Receipt budgetCeiling.ok must be a boolean.');
      } else if (!bcOk) {
        errors.push('Receipt budgetCeiling.ok is false.');
      }
      let bcPct: number | null = null;
      if (!hasOwn(bc, 'maxBudgetPct')) {
        errors.push('Receipt budgetCeiling.maxBudgetPct is required.');
      } else {
        try {
          bcPct = parseMaxBudgetPct(bc['maxBudgetPct'], 'receipt.budgetCeiling.maxBudgetPct', false);
        } catch (err: unknown) {
          errors.push(formatSafeUnknownError(err));
        }
      }
      let bcEvaluatedCount: number | null = null;
      if (
        !hasOwn(bc, 'evaluatedEntryCount') ||
        typeof bc['evaluatedEntryCount'] !== 'number' ||
        !Number.isSafeInteger(bc['evaluatedEntryCount']) ||
        bc['evaluatedEntryCount'] <= 0
      ) {
        errors.push('Receipt budgetCeiling.evaluatedEntryCount must be a positive safe integer.');
      } else {
        bcEvaluatedCount = bc['evaluatedEntryCount'];
      }
      let bcPeakUtilPct: number | null | undefined = undefined;
      if (!hasOwn(bc, 'peakUtilizationPct')) {
        errors.push('Receipt budgetCeiling.peakUtilizationPct is required (number >= 0 or null).');
      } else if (bc['peakUtilizationPct'] === null) {
        bcPeakUtilPct = null;
      } else if (
        typeof bc['peakUtilizationPct'] === 'number' &&
        Number.isFinite(bc['peakUtilizationPct']) &&
        bc['peakUtilizationPct'] >= 0
      ) {
        bcPeakUtilPct = normalizeZero(bc['peakUtilizationPct']);
      } else {
        errors.push(
          'Receipt budgetCeiling.peakUtilizationPct must be a finite non-negative number or null.',
        );
      }
      if (!hasOwn(bc, 'violations') || !isSafeArray(bc['violations'])) {
        errors.push('Receipt budgetCeiling.violations must be an array.');
      } else if (bc['violations'].length > 0) {
        errors.push(
          `Receipt budgetCeiling.violations must be empty (found ${bc['violations'].length} violation(s)).`,
        );
      }
      budgetCeilingSummary = {
        ok: bcOk,
        maxBudgetPct: bcPct,
        evaluatedEntryCount: bcEvaluatedCount,
        peakUtilizationPct: bcPeakUtilPct,
      };
    }
  }

  // Cross-check bidirectional consistency for optional doctor and maxBudgetPct / budgetCeiling.
  const doctorStep = stepsById.get('doctor');
  if (doctorStep === undefined) {
    if (doctorSummary !== null) {
      errors.push('Receipt has non-null top-level "doctor" payload but steps[] omits stage "doctor".');
    }
  } else if (doctorStep.status === 'skipped') {
    errors.push(
      'Receipt stage "doctor" cannot have status="skipped" (doctor stage is only emitted when executed).',
    );
  } else if (doctorStep.status === 'passed' && doctorSummary === null) {
    errors.push('Receipt stage "doctor" has status="passed" but top-level "doctor" is null or omitted.');
  } else if (doctorStep.status !== 'passed' && doctorSummary !== null) {
    errors.push(
      `Receipt has non-null top-level "doctor" payload but stage "doctor" has status="${doctorStep.status}".`,
    );
  }

  if (parsedMaxBudgetPct !== null && budgetCeilingSummary === null) {
    errors.push('Receipt declares "maxBudgetPct" but top-level "budgetCeiling" is null or omitted.');
  } else if (parsedMaxBudgetPct === null && budgetCeilingSummary !== null) {
    errors.push('Receipt has non-null top-level "budgetCeiling" but omits valid "maxBudgetPct".');
  } else if (
    parsedMaxBudgetPct !== null &&
    budgetCeilingSummary !== null &&
    budgetCeilingSummary.maxBudgetPct !== null &&
    budgetCeilingSummary.maxBudgetPct !== parsedMaxBudgetPct
  ) {
    errors.push(
      `Receipt maxBudgetPct (${parsedMaxBudgetPct}) does not match budgetCeiling.maxBudgetPct (${budgetCeilingSummary.maxBudgetPct}).`,
    );
  }

  // Cross-check bidirectional consistency between steps['smoke'] / steps['diff'] and top-level payloads.
  const smokeStep = stepsById.get('smoke');
  if (
    doctorSummary !== null &&
    smokeStep !== undefined &&
    smokeStep.status === 'passed' &&
    doctorSummary.checkSmoke !== true
  ) {
    errors.push(
      `Receipt doctor.checkSmoke must be true while stage "smoke" has status="passed" (got ${formatUntrustedValue(doctorSummary.checkSmoke)}).`,
    );
  }
  if (smokeStep === undefined) {
    if (smokeSummary !== null) {
      errors.push('Receipt has non-null top-level "smoke" payload but steps[] omits stage "smoke".');
    }
  } else if (smokeStep.status === 'passed' && smokeSummary === null) {
    errors.push('Receipt stage "smoke" has status="passed" but top-level "smoke" is null.');
  } else if (smokeStep.status !== 'passed' && smokeSummary !== null) {
    errors.push(
      `Receipt has non-null top-level "smoke" payload but stage "smoke" has status="${smokeStep.status}".`,
    );
  }
  const diffStep = stepsById.get('diff');
  if (diffStep === undefined) {
    if (diffSummary !== null) {
      errors.push('Receipt has non-null top-level "diff" payload but steps[] omits stage "diff".');
    }
  } else if (diffStep.status === 'passed' && diffSummary === null) {
    errors.push('Receipt stage "diff" has status="passed" but top-level "diff" is null or omitted.');
  } else if (diffStep.status !== 'passed' && diffSummary !== null) {
    errors.push(
      `Receipt has non-null top-level "diff" payload but stage "diff" has status="${diffStep.status}".`,
    );
  }

  return {
    parsed: {
      ok: okValue,
      mode,
      archivePath,
      sha256FilePath,
      archiveSha256,
      aggregateSha256,
      packageName,
      packageVersion,
      stepsById,
      doctor: doctorSummary,
      maxBudgetPct: parsedMaxBudgetPct,
      budgetCeiling: budgetCeilingSummary,
      preflight: preflightSummary,
      pack: packSummary,
      verifyArchive: verifyArchiveSummary,
      diff: diffSummary,
      smoke: smokeSummary,
    },
    errors,
  };
}

function verifyScreenshotsSection(params: {
  readonly receiptScreenshots: ParsedReceiptScreenshots | null;
  readonly canonicalReceiptDir: string;
  readonly canonicalBundleDir: string | null;
  readonly rawScreenshotsDirOverride: string | null;
  readonly requireScreenshots: boolean;
}): ReceiptScreenshotsVerifySummary {
  const {
    receiptScreenshots,
    canonicalReceiptDir,
    canonicalBundleDir,
    rawScreenshotsDirOverride,
    requireScreenshots,
  } = params;

  const shouldCheck =
    receiptScreenshots !== null || requireScreenshots || rawScreenshotsDirOverride !== null;

  if (!shouldCheck) {
    return {
      checked: false,
      ok: true,
      required: false,
      resolvedDir: null,
      files: [],
      errors: [],
    };
  }

  const errors: string[] = [];
  let canonicalScreenshotsDir: string | null = null;

  if (rawScreenshotsDirOverride !== null) {
    const dirCheck = validateRegularDirectory(rawScreenshotsDirOverride, '--screenshots-dir');
    if (!dirCheck.ok) {
      errors.push(dirCheck.error);
    } else {
      canonicalScreenshotsDir = dirCheck.canonicalDir;
    }
  }

  if (receiptScreenshots === null) {
    if (requireScreenshots) {
      errors.push(
        'Receipt does not contain passed canonical smoke screenshots required by --require-screenshots.',
      );
    } else {
      errors.push(
        'Option --screenshots-dir was provided, but receipt does not contain smoke.rootPreview.screenshots metadata.',
      );
    }
    return {
      checked: true,
      ok: false,
      required: requireScreenshots || rawScreenshotsDirOverride !== null,
      resolvedDir: canonicalScreenshotsDir,
      files: [],
      errors,
    };
  }

  if (!receiptScreenshots.passed) {
    errors.push('Receipt smoke.rootPreview.screenshots.passed is false.');
  }

  // Validate canonical 3 kinds, uniqueness, clean .png filenames, and filename <-> filePath consistency.
  const seenKinds = new Set<ScreenshotKind>();
  const seenFilenamesLower = new Set<string>();
  const validEntries: ParsedReceiptScreenshotEntry[] = [];
  let shotEntryDiagCount = 0;
  let suppressedShotEntryDiags = 0;
  const pushShotEntryDiag = (msg: string): void => {
    if (shotEntryDiagCount < MAX_ELEMENT_DIAGNOSTIC_ERRORS) {
      errors.push(msg);
      shotEntryDiagCount += 1;
    } else {
      suppressedShotEntryDiags += 1;
    }
  };

  for (const entry of receiptScreenshots.files) {
    if (seenKinds.has(entry.kind)) {
      pushShotEntryDiag(`Receipt screenshots contains duplicate kind "${entry.kind}".`);
      continue;
    }
    seenKinds.add(entry.kind);

    if (!isCleanFilenameWithExt(entry.filename, '.png')) {
      pushShotEntryDiag(
        `Receipt screenshot "${entry.kind}" has invalid filename "${entry.filename}" (must be a clean ".png" basename).`,
      );
      continue;
    }

    const lowerName = entry.filename.toLowerCase();
    if (seenFilenamesLower.has(lowerName)) {
      pushShotEntryDiag(
        `Receipt screenshots contains duplicate/case-colliding filename "${entry.filename}".`,
      );
      continue;
    }
    seenFilenamesLower.add(lowerName);

    const filePathBase = extractCrossPlatformBasename(entry.filePath);
    if (filePathBase === null || filePathBase !== entry.filename) {
      pushShotEntryDiag(
        `Receipt screenshot "${entry.kind}" filePath basename ("${String(filePathBase)}") does not match filename "${entry.filename}".`,
      );
      continue;
    }

    validEntries.push(entry);
  }
  if (suppressedShotEntryDiags > 0) {
    errors.push(
      `Receipt screenshots has ${suppressedShotEntryDiags} additional duplicate/invalid file entry(ies).`,
    );
  }

  for (const reqKind of REQUIRED_SCREENSHOT_KINDS) {
    if (!seenKinds.has(reqKind)) {
      errors.push(`Receipt screenshots is missing required canonical kind "${reqKind}".`);
    }
  }
  if (receiptScreenshots.files.length !== REQUIRED_SCREENSHOT_KINDS.length) {
    errors.push(
      `Receipt screenshots must declare exactly ${REQUIRED_SCREENSHOT_KINDS.length} canonical files (found ${receiptScreenshots.files.length}).`,
    );
  }

  const declaredFilenames: readonly string[] | undefined =
    validEntries.length === REQUIRED_SCREENSHOT_KINDS.length &&
    seenKinds.size === REQUIRED_SCREENSHOT_KINDS.length &&
    receiptScreenshots.files.length === REQUIRED_SCREENSHOT_KINDS.length
      ? validEntries.map((entry) => entry.filename)
      : undefined;

  const isRelocatedScreenshots = rawScreenshotsDirOverride !== null || canonicalBundleDir !== null;

  if (canonicalScreenshotsDir === null) {
    if (rawScreenshotsDirOverride !== null) {
      // Already recorded directory validation error above.
      return {
        checked: true,
        ok: false,
        required: requireScreenshots || true,
        resolvedDir: null,
        ...(declaredFilenames !== undefined ? { declaredFilenames } : {}),
        files: [],
        errors,
      };
    }

    if (canonicalBundleDir !== null) {
      const bundleScreensCandidate = path.join(canonicalBundleDir, 'screens');
      let screensStat: fs.Stats | null = null;
      try {
        screensStat = fs.lstatSync(bundleScreensCandidate);
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          errors.push(
            `Relocated screenshots directory "${bundleScreensCandidate}" does not exist (place screenshots under "<bundle-dir>/screens" or pass --screenshots-dir <dir>).`,
          );
        } else {
          const msg = formatSafeUnknownError(err);
          errors.push(
            `Relocated screenshots directory "${bundleScreensCandidate}" cannot be inspected: ${msg}`,
          );
        }
      }
      if (screensStat !== null) {
        if (screensStat.isSymbolicLink()) {
          errors.push(
            `Relocated screenshots directory "${bundleScreensCandidate}" must not be a symbolic link or junction.`,
          );
        } else if (!screensStat.isDirectory()) {
          errors.push(
            `Relocated screenshots directory "${bundleScreensCandidate}" must be a regular directory.`,
          );
        } else {
          const dirCheck = validateRegularDirectory(
            bundleScreensCandidate,
            'Relocated screenshots directory',
          );
          if (!dirCheck.ok) {
            errors.push(dirCheck.error);
          } else if (!isStrictSubpath(canonicalBundleDir, dirCheck.canonicalDir)) {
            errors.push(
              `Relocated screenshots directory "${bundleScreensCandidate}" escapes --bundle-dir "${canonicalBundleDir}".`,
            );
          } else if (path.basename(dirCheck.canonicalDir) !== 'screens') {
            errors.push(
              `Relocated screenshots directory casing mismatch: expected "screens", on-disk is "${path.basename(dirCheck.canonicalDir)}".`,
            );
          } else {
            canonicalScreenshotsDir = dirCheck.canonicalDir;
          }
        }
      }
    } else {
      if (receiptScreenshots.outputDir.length === 0) {
        errors.push('Receipt screenshots outputDir is empty.');
      } else {
        const rawDirWinErr = validateWindowsPathSegments(
          receiptScreenshots.outputDir,
          receiptScreenshots.outputDir,
          'Receipt screenshots directory',
        );
        if (rawDirWinErr !== null) {
          errors.push(rawDirWinErr);
        } else {
          const rawOutDir = path.isAbsolute(receiptScreenshots.outputDir)
            ? receiptScreenshots.outputDir
            : path.resolve(canonicalReceiptDir, receiptScreenshots.outputDir);
          const dirCheck = validateRegularDirectory(rawOutDir, 'Receipt screenshots directory');
          if (!dirCheck.ok) {
            errors.push(dirCheck.error);
          } else {
            canonicalScreenshotsDir = dirCheck.canonicalDir;
          }
        }
      }
    }
  }

  if (canonicalScreenshotsDir === null) {
    return {
      checked: true,
      ok: false,
      required: requireScreenshots || rawScreenshotsDirOverride !== null,
      resolvedDir: null,
      ...(declaredFilenames !== undefined ? { declaredFilenames } : {}),
      files: [],
      errors,
    };
  }

  let dirEntries: ReadonlySet<string>;
  try {
    dirEntries = new Set(fs.readdirSync(canonicalScreenshotsDir));
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    errors.push(`Failed to list screenshots directory "${canonicalScreenshotsDir}": ${msg}`);
    return {
      checked: true,
      ok: false,
      required: requireScreenshots || rawScreenshotsDirOverride !== null,
      resolvedDir: canonicalScreenshotsDir,
      ...(declaredFilenames !== undefined ? { declaredFilenames } : {}),
      files: [],
      errors,
    };
  }

  const verifiedRecords: VerifiedScreenshotRecord[] = [];
  const seenInodes = new Map<string, ScreenshotKind>();
  for (const entry of validEntries) {
    const candidatePath = path.join(canonicalScreenshotsDir, entry.filename);
    if (!isStrictSubpath(canonicalScreenshotsDir, candidatePath)) {
      errors.push(
        `Screenshot "${entry.kind}" (${entry.filename}) escapes canonical screenshots directory "${canonicalScreenshotsDir}".`,
      );
      verifiedRecords.push({
        kind: entry.kind,
        filename: entry.filename,
        resolvedPath: candidatePath,
        expectedBytes: entry.bytes,
        actualBytes: 0,
        width: 0,
        height: 0,
        ok: false,
      });
      continue;
    }

    // In-place mode: also ensure the receipt's own filePath points strictly to the same canonical file.
    if (!isRelocatedScreenshots) {
      const rawEntryWinErr = validateWindowsPathSegments(
        entry.filePath,
        entry.filePath,
        `Receipt screenshot "${entry.kind}" filePath`,
      );
      if (rawEntryWinErr !== null) {
        errors.push(rawEntryWinErr);
        verifiedRecords.push({
          kind: entry.kind,
          filename: entry.filename,
          resolvedPath: candidatePath,
          expectedBytes: entry.bytes,
          actualBytes: 0,
          width: 0,
          height: 0,
          ok: false,
        });
        continue;
      }
      const receiptFileResolved = path.isAbsolute(entry.filePath)
        ? entry.filePath
        : path.resolve(canonicalReceiptDir, entry.filePath);
      const inPlaceFileCheck = validateRegularNonSymlinkFile(
        receiptFileResolved,
        `Receipt screenshot "${entry.kind}" filePath`,
        canonicalScreenshotsDir,
      );
      if (!inPlaceFileCheck.ok) {
        errors.push(inPlaceFileCheck.error);
        verifiedRecords.push({
          kind: entry.kind,
          filename: entry.filename,
          resolvedPath: candidatePath,
          expectedBytes: entry.bytes,
          actualBytes: 0,
          width: 0,
          height: 0,
          ok: false,
        });
        continue;
      }
      if (!pathsEqual(inPlaceFileCheck.canonicalPath, candidatePath)) {
        errors.push(
          `Receipt screenshot "${entry.kind}" filePath "${entry.filePath}" does not match expected file "${candidatePath}".`,
        );
        verifiedRecords.push({
          kind: entry.kind,
          filename: entry.filename,
          resolvedPath: inPlaceFileCheck.canonicalPath,
          expectedBytes: entry.bytes,
          actualBytes: inPlaceFileCheck.size,
          width: 0,
          height: 0,
          ok: false,
        });
        continue;
      }
    }

    if (!dirEntries.has(entry.filename)) {
      errors.push(
        `Screenshot "${entry.kind}" file "${entry.filename}" is missing (or differs in filename casing) in "${canonicalScreenshotsDir}".`,
      );
      verifiedRecords.push({
        kind: entry.kind,
        filename: entry.filename,
        resolvedPath: candidatePath,
        expectedBytes: entry.bytes,
        actualBytes: 0,
        width: 0,
        height: 0,
        ok: false,
      });
      continue;
    }

    const fileCheck = validateRegularNonSymlinkFile(
      candidatePath,
      `Screenshot "${entry.kind}"`,
      canonicalScreenshotsDir,
    );
    if (!fileCheck.ok) {
      errors.push(fileCheck.error);
      verifiedRecords.push({
        kind: entry.kind,
        filename: entry.filename,
        resolvedPath: candidatePath,
        expectedBytes: entry.bytes,
        actualBytes: 0,
        width: 0,
        height: 0,
        ok: false,
      });
      continue;
    }

    const headerBuf = Buffer.alloc(PNG_HEADER_BYTES);
    let actualBytes = fileCheck.size;
    let bytesRead = 0;
    let fd: number | null = null;
    let ioError: string | null = null;
    try {
      fd = fs.openSync(fileCheck.canonicalPath, OPEN_READONLY_NOFOLLOW);
      const fdStat = fs.fstatSync(fd, { bigint: true });
      if (!fdStat.isFile()) {
        ioError = `Screenshot "${entry.kind}" ("${fileCheck.canonicalPath}") is not a regular file.`;
      } else if (
        fileCheck.lstatIno !== 0n &&
        fdStat.ino !== 0n &&
        (fdStat.dev !== fileCheck.lstatDev || fdStat.ino !== fileCheck.lstatIno)
      ) {
        ioError = `Screenshot "${entry.kind}" ("${fileCheck.canonicalPath}") was replaced on disk between inspection and open.`;
      } else {
        actualBytes = Number(fdStat.size);
        if (fdStat.ino !== 0n) {
          const inodeKey = `${fdStat.dev.toString()}:${fdStat.ino.toString()}`;
          const priorKind = seenInodes.get(inodeKey);
          if (priorKind !== undefined) {
            ioError = `Screenshot "${entry.kind}" ("${entry.filename}") shares the same underlying file/inode (hardlink duplicate) as "${priorKind}".`;
          } else {
            seenInodes.set(inodeKey, entry.kind);
          }
        }
        if (ioError === null) {
          while (bytesRead < PNG_HEADER_BYTES) {
            const chunk = fs.readSync(
              fd,
              headerBuf,
              bytesRead,
              PNG_HEADER_BYTES - bytesRead,
              bytesRead,
            );
            if (chunk === 0) {
              break;
            }
            bytesRead += chunk;
          }
        }
      }
    } catch (err: unknown) {
      const msg = formatSafeUnknownError(err);
      ioError = `Failed to read screenshot "${entry.kind}" ("${fileCheck.canonicalPath}"): ${msg}`;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Best-effort close.
        }
      }
    }

    if (ioError !== null) {
      errors.push(ioError);
      verifiedRecords.push({
        kind: entry.kind,
        filename: entry.filename,
        resolvedPath: fileCheck.canonicalPath,
        expectedBytes: entry.bytes,
        actualBytes,
        width: 0,
        height: 0,
        ok: false,
      });
      continue;
    }

    let fileOk = true;
    if (actualBytes <= 0 || actualBytes !== entry.bytes) {
      errors.push(
        `Screenshot "${entry.kind}" ("${entry.filename}") byte size mismatch: receipt=${entry.bytes} B, on-disk=${actualBytes} B.`,
      );
      fileOk = false;
    }

    const pngCheck = inspectPngHeaderBuffer(headerBuf.subarray(0, bytesRead));
    let width = 0;
    let height = 0;
    if (!pngCheck.ok) {
      errors.push(`Screenshot "${entry.kind}" ("${entry.filename}"): ${pngCheck.error}`);
      fileOk = false;
    } else {
      width = pngCheck.info.width;
      height = pngCheck.info.height;
    }

    verifiedRecords.push({
      kind: entry.kind,
      filename: entry.filename,
      resolvedPath: fileCheck.canonicalPath,
      expectedBytes: entry.bytes,
      actualBytes,
      width,
      height,
      ok: fileOk,
    });
  }

  return {
    checked: true,
    ok: errors.length === 0,
    required: requireScreenshots || rawScreenshotsDirOverride !== null,
    resolvedDir: canonicalScreenshotsDir,
    ...(declaredFilenames !== undefined ? { declaredFilenames } : {}),
    files: verifiedRecords,
    errors,
  };
}

function tryVerifyArchiveWithPreVerifiedHint(
  resolvedArchivePath: string,
  resolvedSha256Path: string,
  hint: unknown,
  maxArchiveUncompressedBytes: number | undefined,
  maxArchiveFileBytes: number | undefined,
  requireManifest: boolean,
): {
  readonly report: ReleaseVerifyReport;
  readonly verifiedManifest: VerifiedArchiveManifestInfo | null;
  readonly sha256SidecarSha256: string;
  readonly sha256SidecarBytes: number;
} | null {
  if (!isPlainObject(hint)) {
    return null;
  }
  let hintSha: unknown;
  let hintVerifyRaw: unknown;
  let rawHintCap: unknown;
  let rawHintManifest: unknown;
  let hvOk: unknown;
  let hvMode: unknown;
  let hvBudgetsOk: unknown;
  let hvErrors: unknown;
  let hvArchiveSha256: unknown;
  let hvArchiveBytes: unknown;
  let hvFileCount: unknown;
  let hvAggregateSha256: unknown;
  let hvPackageName: unknown;
  let hvPackageVersion: unknown;
  let validatedHintManifest: VerifiedArchiveManifestInfo | null = null;
  try {
    hintSha = hint['archiveSha256'];
    hintVerifyRaw = hint['archiveVerify'];
    if (
      typeof hintSha !== 'string' ||
      !SHA256_HEX_RE.test(hintSha) ||
      !isPlainObject(hintVerifyRaw)
    ) {
      return null;
    }
    rawHintCap = hint['verifiedMaxUncompressedBytes'];
    rawHintManifest = hint['verifiedManifest'];
    hvOk = hintVerifyRaw['ok'];
    hvMode = hintVerifyRaw['mode'];
    hvBudgetsOk = hintVerifyRaw['budgetsOk'];
    hvErrors = hintVerifyRaw['errors'];
    hvArchiveSha256 = hintVerifyRaw['archiveSha256'];
    hvArchiveBytes = hintVerifyRaw['archiveBytes'];
    hvFileCount = hintVerifyRaw['fileCount'];
    hvAggregateSha256 = hintVerifyRaw['aggregateSha256'];
    hvPackageName = hintVerifyRaw['packageName'];
    hvPackageVersion = hintVerifyRaw['packageVersion'];
    if (!isSafeArray(hvErrors)) {
      return null;
    }
    const hvErrorsLen: unknown = hvErrors.length;
    if (typeof hvErrorsLen !== 'number' || !Number.isSafeInteger(hvErrorsLen) || hvErrorsLen !== 0) {
      return null;
    }
  } catch {
    return null;
  }
  if (
    hvOk !== true ||
    hvMode !== 'verify' ||
    hvBudgetsOk !== true ||
    hvArchiveSha256 !== hintSha ||
    typeof hvArchiveBytes !== 'number' ||
    !Number.isSafeInteger(hvArchiveBytes) ||
    hvArchiveBytes <= 0 ||
    typeof hvFileCount !== 'number' ||
    !Number.isSafeInteger(hvFileCount) ||
    hvFileCount <= 0 ||
    typeof hvAggregateSha256 !== 'string' ||
    !SHA256_HEX_RE.test(hvAggregateSha256) ||
    typeof hvPackageName !== 'string' ||
    hvPackageName.length === 0 ||
    typeof hvPackageVersion !== 'string' ||
    hvPackageVersion.length === 0
  ) {
    return null;
  }
  if (
    maxArchiveUncompressedBytes !== undefined &&
    (typeof maxArchiveUncompressedBytes !== 'number' ||
      !Number.isSafeInteger(maxArchiveUncompressedBytes) ||
      maxArchiveUncompressedBytes <= 0)
  ) {
    return null;
  }
  const effectiveCap = maxArchiveUncompressedBytes ?? DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES;
  if (
    rawHintCap !== undefined &&
    (typeof rawHintCap !== 'number' || !Number.isSafeInteger(rawHintCap) || rawHintCap <= 0)
  ) {
    return null;
  }
  const hintVerifiedCap =
    rawHintCap !== undefined ? rawHintCap : DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES;
  if (
    hintVerifiedCap > effectiveCap ||
    hvArchiveBytes > effectiveCap ||
    (maxArchiveFileBytes !== undefined && hvArchiveBytes > maxArchiveFileBytes)
  ) {
    return null;
  }

  // Require an unforgeable pack.ts WeakMap binding on EVERY preVerifiedArchive fast-path call
  // (whether or not verifiedManifest was provided) so forged archiveVerify reports or tight
  // maxArchiveUncompressedBytes caps can NEVER bypass full on-disk archive verification.
  const bound = lookupVerifiedArchiveBinding(
    {
      archiveVerify: hintVerifyRaw,
      verifiedManifest: rawHintManifest,
    },
    hvArchiveSha256,
    effectiveCap,
  );
  if (
    bound === null ||
    bound.archiveBytes !== hvArchiveBytes ||
    bound.fileCount !== hvFileCount ||
    bound.aggregateSha256 !== hvAggregateSha256 ||
    bound.packageName !== hvPackageName ||
    bound.packageVersion !== hvPackageVersion
  ) {
    return null;
  }
  validatedHintManifest = bound.frozenManifest;
  if (requireManifest && validatedHintManifest === null) {
    return null;
  }

  const verifyStart = performance.now();
  const MAX_SHA_SIDECAR_BYTES = 4096;
  const CHUNK_BYTES = 64 * 1024;

  // Cryptographically verify on-disk archive via O_NOFOLLOW streaming SHA-256.
  let archFd: number | null = null;
  let actualArchSha = '';
  let actualArchBytes = 0;
  try {
    archFd = fs.openSync(resolvedArchivePath, OPEN_READONLY_NOFOLLOW);
    const fstat = fs.fstatSync(archFd, { bigint: true });
    if (!fstat.isFile()) {
      return null;
    }
    const fdSize = Number(fstat.size);
    if (!Number.isSafeInteger(fdSize) || fdSize !== hvArchiveBytes) {
      return null;
    }
    const hash = crypto.createHash('sha256');
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, fdSize + 1));
    for (;;) {
      const readNow = fs.readSync(archFd, chunk, 0, chunk.byteLength, null);
      if (readNow === 0) {
        break;
      }
      actualArchBytes += readNow;
      if (actualArchBytes > hvArchiveBytes) {
        return null;
      }
      hash.update(chunk.subarray(0, readNow));
    }
    if (actualArchBytes !== hvArchiveBytes) {
      return null;
    }
    actualArchSha = hash.digest('hex');
  } catch {
    return null;
  } finally {
    if (archFd !== null) {
      try {
        fs.closeSync(archFd);
      } catch {
        // Best-effort close.
      }
    }
  }

  if (actualArchSha !== hintSha) {
    return null;
  }

  // Cryptographically verify on-disk .sha256 sidecar via O_NOFOLLOW + strict UTF-8 + strict single-line LF parse.
  let shaFd: number | null = null;
  let sha256SidecarSha256 = '';
  let sha256SidecarBytes = 0;
  try {
    shaFd = fs.openSync(resolvedSha256Path, OPEN_READONLY_NOFOLLOW);
    const shaStat = fs.fstatSync(shaFd, { bigint: true });
    if (!shaStat.isFile()) {
      return null;
    }
    const shaSize = Number(shaStat.size);
    if (!Number.isSafeInteger(shaSize) || shaSize <= 0 || shaSize > MAX_SHA_SIDECAR_BYTES) {
      return null;
    }
    const shaBuf = Buffer.allocUnsafe(shaSize + 1);
    let shaRead = 0;
    while (shaRead < shaBuf.byteLength) {
      const n = fs.readSync(shaFd, shaBuf, shaRead, shaBuf.byteLength - shaRead, shaRead);
      if (n === 0) {
        break;
      }
      shaRead += n;
    }
    if (shaRead !== shaSize) {
      return null;
    }
    const exactShaBuf = shaBuf.subarray(0, shaRead);
    const shaText = STRICT_UTF8_DECODER.decode(exactShaBuf);
    const parsedSha = parseSha256FileContent(shaText);
    if (
      parsedSha === null ||
      parsedSha.sha256 !== actualArchSha ||
      parsedSha.filename !== path.basename(resolvedArchivePath)
    ) {
      return null;
    }
    sha256SidecarSha256 = crypto.createHash('sha256').update(exactShaBuf).digest('hex');
    sha256SidecarBytes = shaRead;
  } catch {
    return null;
  } finally {
    if (shaFd !== null) {
      try {
        fs.closeSync(shaFd);
      } catch {
        // Best-effort close.
      }
    }
  }

  const derived = createDerivedVerifiedArchiveReport({
    sourceVerify: hintVerifyRaw,
    sourceManifest: rawHintManifest,
    expectedArchiveSha256: actualArchSha,
    maxUncompressedBytes: effectiveCap,
    archivePath: resolvedArchivePath,
    sha256FilePath: resolvedSha256Path,
    durationMs: roundMs(performance.now() - verifyStart),
  });
  if (derived === null) {
    return null;
  }
  return {
    report: derived.report,
    verifiedManifest: derived.verifiedManifest,
    sha256SidecarSha256,
    sha256SidecarBytes,
  };
}

export interface VerifyReleaseReceiptWithManifestResult {
  readonly report: ReleaseReceiptVerifyReport;
  readonly verifiedArchiveManifest: VerifiedArchiveManifestInfo | null;
  readonly receiptSha256: string | null;
  readonly receiptBytes: number | null;
  readonly sha256SidecarSha256: string | null;
  readonly sha256SidecarBytes: number | null;
}

function verifyReleaseReceiptInternal(
  options: VerifyReleaseReceiptOptions,
  needManifest: boolean,
): VerifyReleaseReceiptWithManifestResult {
  const start = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    const label = formatUntrustedValue(rawOptions);
    const err = `Invalid verify options "${label}" (expected plain object).`;
    return {
      report: {
        ok: false,
        resolutionMode: 'in-place',
        receiptPath: label,
        bundleDir: null,
        receiptMode: null,
        packageName: null,
        packageVersion: null,
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        smokeIncluded: false,
        archiveVerify: null,
        screenshots: {
          checked: false,
          ok: true,
          required: false,
          resolvedDir: null,
          files: [],
          errors: [],
        },
        checks: [
          {
            id: 'receipt-file',
            ok: false,
            status: 'failed',
            summary: 'FAIL (invalid configuration)',
            errors: [err],
          },
        ],
        durationMs: roundMs(performance.now() - start),
        errors: [err],
      },
      verifiedArchiveManifest: null,
      receiptSha256: null,
      receiptBytes: null,
      sha256SidecarSha256: null,
      sha256SidecarBytes: null,
    };
  }
  let rawReceiptPath: unknown;
  let rawBundleDirInput: unknown;
  let rawScreenshotsDirInput: unknown;
  let rawRequireScreenshotsInput: unknown;
  let rawRequireFullInput: unknown;
  let rawRequireSmokeInput: unknown;
  let rawMaxReceiptBytesInput: unknown;
  let rawMaxArchiveUncompressedBytes: unknown;
  let rawMaxArchiveFileBytes: unknown;
  let rawPreVerifiedArchive: unknown;
  let rawPreReadReceipt: unknown;
  try {
    rawReceiptPath = options.receiptPath;
    rawBundleDirInput = options.bundleDir;
    rawScreenshotsDirInput = options.screenshotsDir;
    rawRequireScreenshotsInput = options.requireScreenshots;
    rawRequireFullInput = options.requireFull;
    rawRequireSmokeInput = options.requireSmoke;
    rawMaxReceiptBytesInput = options.maxReceiptBytes;
    rawMaxArchiveUncompressedBytes = options.maxArchiveUncompressedBytes;
    rawMaxArchiveFileBytes = options.maxArchiveFileBytes;
    rawPreVerifiedArchive = options.preVerifiedArchive;
    rawPreReadReceipt = options.preReadReceipt;
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    const configErr = `Invalid verify options: failed reading option property (${msg}).`;
    return {
      report: {
        ok: false,
        resolutionMode: 'in-place',
        receiptPath: '[Object]',
        bundleDir: null,
        receiptMode: null,
        packageName: null,
        packageVersion: null,
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        smokeIncluded: false,
        archiveVerify: null,
        screenshots: {
          checked: false,
          ok: true,
          required: false,
          resolvedDir: null,
          files: [],
          errors: [],
        },
        checks: [
          {
            id: 'receipt-file',
            ok: false,
            status: 'failed',
            summary: 'FAIL (invalid configuration)',
            errors: [configErr],
          },
        ],
        durationMs: roundMs(performance.now() - start),
        errors: [configErr],
      },
      verifiedArchiveManifest: null,
      receiptSha256: null,
      receiptBytes: null,
      sha256SidecarSha256: null,
      sha256SidecarBytes: null,
    };
  }
  const rawBundleDir = (rawBundleDirInput ?? null) as string | null;
  const safeRawReceiptPath = formatUntrustedValue(rawReceiptPath);
  const safeRawBundleDir: string | null =
    rawBundleDir !== null ? formatUntrustedValue(rawBundleDir) : null;
  const rawScreenshotsDir = (rawScreenshotsDirInput ?? null) as string | null;
  const rawRequireScreenshots: unknown =
    rawRequireScreenshotsInput !== undefined ? rawRequireScreenshotsInput : false;
  const rawRequireFull: unknown =
    rawRequireFullInput !== undefined ? rawRequireFullInput : false;
  const rawRequireSmoke: unknown =
    rawRequireSmokeInput !== undefined ? rawRequireSmokeInput : false;
  const maxReceiptBytes = (
    rawMaxReceiptBytesInput !== undefined ? rawMaxReceiptBytesInput : MAX_RECEIPT_FILE_BYTES
  ) as number;
  const resolutionMode: ReceiptVerificationMode =
    rawBundleDir !== null || rawScreenshotsDir !== null ? 'relocated' : 'in-place';

  const checks: ReceiptCheckSummary[] = [];
  const allErrors: string[] = [];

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
  if (!Number.isSafeInteger(maxReceiptBytes) || maxReceiptBytes <= 0) {
    configErrors.push(
      `Invalid maxReceiptBytes "${formatUntrustedValue(maxReceiptBytes)}" (expected positive safe integer).`,
    );
  }
  if (
    rawMaxArchiveUncompressedBytes !== undefined &&
    (typeof rawMaxArchiveUncompressedBytes !== 'number' ||
      !Number.isSafeInteger(rawMaxArchiveUncompressedBytes) ||
      rawMaxArchiveUncompressedBytes <= 0)
  ) {
    configErrors.push(
      `Invalid maxArchiveUncompressedBytes "${formatUntrustedValue(rawMaxArchiveUncompressedBytes)}" (expected positive safe integer).`,
    );
  }
  if (
    rawMaxArchiveFileBytes !== undefined &&
    (typeof rawMaxArchiveFileBytes !== 'number' ||
      !Number.isSafeInteger(rawMaxArchiveFileBytes) ||
      rawMaxArchiveFileBytes <= 0)
  ) {
    configErrors.push(
      `Invalid maxArchiveFileBytes "${formatUntrustedValue(rawMaxArchiveFileBytes)}" (expected positive safe integer).`,
    );
  }
  if (configErrors.length > 0) {
    checks.push({
      id: 'receipt-file',
      ok: false,
      status: 'failed',
      summary: 'FAIL (invalid configuration)',
      errors: configErrors,
    });
    return {
      report: {
        ok: false,
        resolutionMode,
        receiptPath: safeRawReceiptPath,
        bundleDir: safeRawBundleDir,
        receiptMode: null,
        packageName: null,
        packageVersion: null,
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        smokeIncluded: false,
        archiveVerify: null,
        screenshots: {
          checked: false,
          ok: true,
          required: rawRequireScreenshots === true || rawScreenshotsDir !== null,
          resolvedDir: null,
          files: [],
          errors: [],
        },
        checks,
        durationMs: roundMs(performance.now() - start),
        errors: configErrors,
      },
      verifiedArchiveManifest: null,
      receiptSha256: null,
      receiptBytes: null,
      sha256SidecarSha256: null,
      sha256SidecarBytes: null,
    };
  }
  const requireScreenshots = rawRequireScreenshots as boolean;
  const requireFull = rawRequireFull as boolean;
  const requireSmoke = rawRequireSmoke as boolean;
  const validatedMaxArchiveUncompressedBytes = rawMaxArchiveUncompressedBytes as number | undefined;
  const validatedMaxArchiveFileBytes = rawMaxArchiveFileBytes as number | undefined;

  // Stage 1: Receipt file inspection & JSON parsing.
  const readResult = readReceiptJsonFile(
    rawReceiptPath as string,
    maxReceiptBytes,
    rawPreReadReceipt,
  );
  if (!readResult.ok) {
    checks.push({
      id: 'receipt-file',
      ok: false,
      status: 'failed',
      summary: `FAIL (${readResult.errors.length} error(s))`,
      errors: readResult.errors,
    });
    appendErrors(allErrors, readResult.errors);
    for (const skippedId of ['receipt-schema', 'policy-gates', 'archive', 'provenance', 'screenshots'] as const) {
      checks.push({
        id: skippedId,
        ok: true,
        status: 'skipped',
        summary: 'SKIPPED (receipt file could not be loaded)',
        errors: [],
      });
    }
    return {
      report: {
        ok: false,
        resolutionMode,
        receiptPath: readResult.resolvedPath,
        bundleDir: safeRawBundleDir,
        receiptMode: null,
        packageName: null,
        packageVersion: null,
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        smokeIncluded: false,
        archiveVerify: null,
        screenshots: {
          checked: false,
          ok: true,
          required: requireScreenshots || rawScreenshotsDir !== null,
          resolvedDir: null,
          files: [],
          errors: [],
        },
        checks,
        durationMs: roundMs(performance.now() - start),
        errors: allErrors,
      },
      verifiedArchiveManifest: null,
      receiptSha256: readResult.receiptSha256,
      receiptBytes: readResult.receiptBytes,
      sha256SidecarSha256: null,
      sha256SidecarBytes: null,
    };
  }

  const canonicalReceiptPath = readResult.canonicalReceiptPath;
  const canonicalReceiptDir = path.dirname(canonicalReceiptPath);
  const receiptSha256 = readResult.receiptSha256;
  const receiptBytes = readResult.receiptBytes;
  checks.push({
    id: 'receipt-file',
    ok: true,
    status: 'passed',
    summary: `PASS (${path.basename(canonicalReceiptPath)})`,
    errors: [],
  });

  // Stage 2: Strict Commit 12 ReleaseCutReport JSON schema validation.
  const schemaResult = parseAndValidateReceiptSchema(readResult.parsed);
  const parsedReceipt = schemaResult.parsed;
  checks.push({
    id: 'receipt-schema',
    ok: schemaResult.errors.length === 0,
    status: schemaResult.errors.length === 0 ? 'passed' : 'failed',
    summary:
      schemaResult.errors.length === 0
        ? `PASS (mode=${parsedReceipt?.mode ?? 'unknown'}, stages=${parsedReceipt?.stepsById.size ?? 0})`
        : `FAIL (${schemaResult.errors.length} schema/stage error(s))`,
    errors: schemaResult.errors,
  });
  appendErrors(allErrors, schemaResult.errors);

  if (parsedReceipt === null) {
    for (const skippedId of ['policy-gates', 'archive', 'provenance', 'screenshots'] as const) {
      checks.push({
        id: skippedId,
        ok: true,
        status: 'skipped',
        summary: 'SKIPPED (receipt root is not a JSON object)',
        errors: [],
      });
    }
    return {
      report: {
        ok: false,
        resolutionMode,
        receiptPath: canonicalReceiptPath,
        bundleDir: safeRawBundleDir,
        receiptMode: null,
        packageName: null,
        packageVersion: null,
        archivePath: null,
        sha256FilePath: null,
        archiveSha256: null,
        aggregateSha256: null,
        smokeIncluded: false,
        archiveVerify: null,
        screenshots: {
          checked: false,
          ok: true,
          required: requireScreenshots || rawScreenshotsDir !== null,
          resolvedDir: null,
          files: [],
          errors: [],
        },
        checks,
        durationMs: roundMs(performance.now() - start),
        errors: allErrors,
      },
      verifiedArchiveManifest: null,
      receiptSha256,
      receiptBytes,
      sha256SidecarSha256: null,
      sha256SidecarBytes: null,
    };
  }

  const smokeStep = parsedReceipt.stepsById.get('smoke');
  const smokePassed =
    smokeStep !== undefined &&
    smokeStep.status === 'passed' &&
    smokeStep.ok === true &&
    parsedReceipt.smoke !== null &&
    parsedReceipt.smoke.ok === true;

  // Stage 3: Policy gates (--require-full, --require-smoke, --require-screenshots).
  const policyErrors: string[] = [];
  if (requireFull && parsedReceipt.mode !== 'full') {
    policyErrors.push(
      `Policy gate --require-full failed: receipt mode is "${String(parsedReceipt.mode)}" (expected "full").`,
    );
  }
  if (requireSmoke) {
    if (smokeStep === undefined || smokeStep.status !== 'passed' || smokeStep.ok !== true) {
      policyErrors.push(
        `Policy gate --require-smoke failed: receipt smoke stage status is "${smokeStep?.status ?? 'missing'}" (expected "passed").`,
      );
    }
    if (parsedReceipt.smoke === null || parsedReceipt.smoke.ok !== true) {
      policyErrors.push(
        'Policy gate --require-smoke failed: receipt does not contain a passed smoke report.',
      );
    }
  }
  if (requireScreenshots) {
    const sc = parsedReceipt.smoke?.screenshots ?? null;
    if (sc === null || !sc.passed) {
      policyErrors.push(
        'Policy gate --require-screenshots failed: receipt does not contain passed canonical smoke screenshots.',
      );
    }
  }

  const hasPolicyFlags = requireFull || requireSmoke || requireScreenshots;
  checks.push({
    id: 'policy-gates',
    ok: policyErrors.length === 0,
    status: !hasPolicyFlags ? 'skipped' : policyErrors.length === 0 ? 'passed' : 'failed',
    summary: !hasPolicyFlags
      ? 'SKIPPED (no strict policy flags set)'
      : policyErrors.length === 0
        ? 'PASS'
        : `FAIL (${policyErrors.length} policy violation(s))`,
    errors: policyErrors,
  });
  appendErrors(allErrors, policyErrors);

  // Resolve optional --bundle-dir once for both archive and screenshots.
  let canonicalBundleDir: string | null = null;
  let bundleDirError: string | null = null;
  if (rawBundleDir !== null) {
    const bundleCheck = validateRegularDirectory(rawBundleDir, '--bundle-dir');
    if (!bundleCheck.ok) {
      bundleDirError = bundleCheck.error;
    } else {
      canonicalBundleDir = bundleCheck.canonicalDir;
    }
  }

  // Stage 4: Archive & checksum cryptographic verification via verifyReleaseArchive.
  const archiveErrors: string[] = [];
  let resolvedArchivePath: string | null = null;
  let resolvedSha256Path: string | null = null;
  let archiveVerifyReport: ReleaseVerifyReport | null = null;
  let verifiedArchiveManifest: VerifiedArchiveManifestInfo | null = null;
  let sha256SidecarSha256: string | null = null;
  let sha256SidecarBytes: number | null = null;

  if (bundleDirError !== null) {
    archiveErrors.push(bundleDirError);
  } else if (parsedReceipt.archivePath === null || parsedReceipt.sha256FilePath === null) {
    archiveErrors.push(
      'Cannot verify release archive: receipt is missing valid archivePath or sha256FilePath.',
    );
  } else if (canonicalBundleDir !== null) {
    const archiveBase = extractCrossPlatformBasename(parsedReceipt.archivePath);
    const shaBase = extractCrossPlatformBasename(parsedReceipt.sha256FilePath);
    if (archiveBase === null || !isCleanFilenameWithExt(archiveBase, '.tar.gz')) {
      archiveErrors.push(
        `Receipt archivePath "${parsedReceipt.archivePath}" does not yield a clean ".tar.gz" filename for --bundle-dir resolution.`,
      );
    }
    if (shaBase === null || !isCleanFilenameWithExt(shaBase, '.sha256')) {
      archiveErrors.push(
        `Receipt sha256FilePath "${parsedReceipt.sha256FilePath}" does not yield a clean ".sha256" filename for --bundle-dir resolution.`,
      );
    }

    if (archiveErrors.length === 0 && archiveBase !== null && shaBase !== null) {
      const candidateArchive = path.join(canonicalBundleDir, archiveBase);
      const candidateSha = path.join(canonicalBundleDir, shaBase);
      if (pathsEqual(candidateArchive, candidateSha)) {
        archiveErrors.push('Resolved archivePath and sha256FilePath point to the same file.');
      } else {
        const archiveFileCheck = validateRegularNonSymlinkFile(
          candidateArchive,
          'Relocated release archive',
          canonicalBundleDir,
        );
        if (!archiveFileCheck.ok) {
          archiveErrors.push(archiveFileCheck.error);
        } else if (path.basename(archiveFileCheck.canonicalPath) !== archiveBase) {
          archiveErrors.push(
            `Relocated release archive filename casing mismatch: receipt expects "${archiveBase}", on-disk is "${path.basename(archiveFileCheck.canonicalPath)}".`,
          );
        } else {
          resolvedArchivePath = archiveFileCheck.canonicalPath;
        }

        const shaFileCheck = validateRegularNonSymlinkFile(
          candidateSha,
          'Relocated archive checksum file',
          canonicalBundleDir,
        );
        if (!shaFileCheck.ok) {
          archiveErrors.push(shaFileCheck.error);
        } else if (path.basename(shaFileCheck.canonicalPath) !== shaBase) {
          archiveErrors.push(
            `Relocated archive checksum filename casing mismatch: receipt expects "${shaBase}", on-disk is "${path.basename(shaFileCheck.canonicalPath)}".`,
          );
        } else {
          resolvedSha256Path = shaFileCheck.canonicalPath;
        }
      }
    }
  } else {
    const archiveBase = extractCrossPlatformBasename(parsedReceipt.archivePath);
    const shaBase = extractCrossPlatformBasename(parsedReceipt.sha256FilePath);
    if (archiveBase === null || !isCleanFilenameWithExt(archiveBase, '.tar.gz')) {
      archiveErrors.push(
        `Receipt archivePath "${parsedReceipt.archivePath}" does not target a clean ".tar.gz" filename.`,
      );
    }
    if (shaBase === null || !isCleanFilenameWithExt(shaBase, '.sha256')) {
      archiveErrors.push(
        `Receipt sha256FilePath "${parsedReceipt.sha256FilePath}" does not target a clean ".sha256" filename.`,
      );
    }

    if (archiveErrors.length === 0) {
      const rawArchWinErr = validateWindowsPathSegments(
        parsedReceipt.archivePath,
        parsedReceipt.archivePath,
        'Release archive',
      );
      if (rawArchWinErr !== null) {
        archiveErrors.push(rawArchWinErr);
      }
      const rawShaWinErr = validateWindowsPathSegments(
        parsedReceipt.sha256FilePath,
        parsedReceipt.sha256FilePath,
        'Archive checksum file',
      );
      if (rawShaWinErr !== null) {
        archiveErrors.push(rawShaWinErr);
      }
    }

    if (archiveErrors.length === 0) {
      const rawArch = path.isAbsolute(parsedReceipt.archivePath)
        ? parsedReceipt.archivePath
        : path.resolve(canonicalReceiptDir, parsedReceipt.archivePath);
      const rawSha = path.isAbsolute(parsedReceipt.sha256FilePath)
        ? parsedReceipt.sha256FilePath
        : path.resolve(canonicalReceiptDir, parsedReceipt.sha256FilePath);

      const archiveFileCheck = validateRegularNonSymlinkFile(rawArch, 'Release archive', null);
      if (!archiveFileCheck.ok) {
        archiveErrors.push(archiveFileCheck.error);
      } else if (archiveBase !== null && path.basename(archiveFileCheck.canonicalPath) !== archiveBase) {
        archiveErrors.push(
          `Release archive filename casing mismatch: receipt expects "${archiveBase}", on-disk is "${path.basename(archiveFileCheck.canonicalPath)}".`,
        );
      } else {
        resolvedArchivePath = archiveFileCheck.canonicalPath;
      }

      const shaFileCheck = validateRegularNonSymlinkFile(rawSha, 'Archive checksum file', null);
      if (!shaFileCheck.ok) {
        archiveErrors.push(shaFileCheck.error);
      } else if (shaBase !== null && path.basename(shaFileCheck.canonicalPath) !== shaBase) {
        archiveErrors.push(
          `Archive checksum filename casing mismatch: receipt expects "${shaBase}", on-disk is "${path.basename(shaFileCheck.canonicalPath)}".`,
        );
      } else {
        resolvedSha256Path = shaFileCheck.canonicalPath;
      }

      if (
        resolvedArchivePath !== null &&
        resolvedSha256Path !== null &&
        pathsEqual(resolvedArchivePath, resolvedSha256Path)
      ) {
        archiveErrors.push('Resolved archivePath and sha256FilePath point to the same file.');
      }
    }
  }

  if (archiveErrors.length === 0 && resolvedArchivePath !== null && resolvedSha256Path !== null) {
    const mustReadArchiveManifest = needManifest || parsedReceipt.maxBudgetPct !== null;
    const preVerifiedRes =
      rawPreVerifiedArchive !== undefined
        ? tryVerifyArchiveWithPreVerifiedHint(
            resolvedArchivePath,
            resolvedSha256Path,
            rawPreVerifiedArchive,
            validatedMaxArchiveUncompressedBytes,
            validatedMaxArchiveFileBytes,
            mustReadArchiveManifest,
          )
        : null;
    if (preVerifiedRes !== null) {
      archiveVerifyReport = preVerifiedRes.report;
      verifiedArchiveManifest = preVerifiedRes.verifiedManifest;
      sha256SidecarSha256 = preVerifiedRes.sha256SidecarSha256;
      sha256SidecarBytes = preVerifiedRes.sha256SidecarBytes;
    } else {
      const archiveRes = verifyAndReadReleaseArchive({
        archivePath: resolvedArchivePath,
        sha256FilePath: resolvedSha256Path,
        ...(validatedMaxArchiveUncompressedBytes !== undefined
          ? { maxUncompressedBytes: validatedMaxArchiveUncompressedBytes }
          : {}),
        ...(validatedMaxArchiveFileBytes !== undefined
          ? { maxArchiveFileBytes: validatedMaxArchiveFileBytes }
          : {}),
      });
      archiveVerifyReport = archiveRes.report;
      verifiedArchiveManifest = archiveRes.verifiedManifest;
      sha256SidecarSha256 = archiveRes.sha256SidecarSha256 ?? null;
      sha256SidecarBytes = archiveRes.sha256SidecarBytes ?? null;
    }
    if (!archiveVerifyReport.ok) {
      if (archiveVerifyReport.errors.length > 0) {
        appendErrors(archiveErrors, archiveVerifyReport.errors);
      } else {
        archiveErrors.push('verifyReleaseArchive reported ok=false.');
      }
    }
    if (!archiveVerifyReport.budgetsOk) {
      const hasBudgetErr = archiveErrors.some((e) => /budget/i.test(e));
      if (!hasBudgetErr) {
        archiveErrors.push('verifyReleaseArchive reported budgetsOk=false.');
      }
    }
  }

  checks.push({
    id: 'archive',
    ok: archiveErrors.length === 0,
    status: archiveErrors.length === 0 ? 'passed' : 'failed',
    summary:
      archiveErrors.length === 0 && archiveVerifyReport !== null
        ? `PASS (${archiveVerifyReport.fileCount} files, ${archiveVerifyReport.archiveBytes} B, budgets=PASS)`
        : `FAIL (${archiveErrors.length} error(s))`,
    errors: archiveErrors,
  });
  appendErrors(allErrors, archiveErrors);

  // Stage 5: End-to-end cryptographic provenance cross-checks.
  const provenanceErrors: string[] = [];
  if (archiveVerifyReport !== null && archiveVerifyReport.ok) {
    if (
      parsedReceipt.archiveSha256 !== null &&
      archiveVerifyReport.archiveSha256 !== parsedReceipt.archiveSha256
    ) {
      provenanceErrors.push(
        `Archive SHA-256 mismatch vs receipt: receipt=${parsedReceipt.archiveSha256}, verified=${archiveVerifyReport.archiveSha256}.`,
      );
    }
    if (
      parsedReceipt.aggregateSha256 !== null &&
      archiveVerifyReport.aggregateSha256 !== parsedReceipt.aggregateSha256
    ) {
      provenanceErrors.push(
        `Aggregate SHA-256 mismatch vs receipt: receipt=${parsedReceipt.aggregateSha256}, verified=${formatUntrustedValue(archiveVerifyReport.aggregateSha256)}.`,
      );
    }
    if (parsedReceipt.maxBudgetPct !== null) {
      if (verifiedArchiveManifest === null) {
        provenanceErrors.push(
          `Cannot re-evaluate receipt maxBudgetPct (${parsedReceipt.maxBudgetPct}%): verified archive manifest is unavailable.`,
        );
      } else {
        try {
          const recheckCeiling = evaluateBudgetUtilizationCeiling(
            verifiedArchiveManifest.manifest,
            parsedReceipt.maxBudgetPct,
          );
          if (!recheckCeiling.ok) {
            provenanceErrors.push(
              `Archive fails receipt maxBudgetPct (${parsedReceipt.maxBudgetPct}%): ${recheckCeiling.violations[0]?.message ?? 'budget utilization ceiling exceeded'}`,
            );
          }
          if (
            parsedReceipt.budgetCeiling !== null &&
            parsedReceipt.budgetCeiling.evaluatedEntryCount !== null &&
            parsedReceipt.budgetCeiling.evaluatedEntryCount !== recheckCeiling.evaluatedEntryCount
          ) {
            provenanceErrors.push(
              `Receipt budgetCeiling.evaluatedEntryCount mismatch vs archive: receipt=${parsedReceipt.budgetCeiling.evaluatedEntryCount}, verified=${recheckCeiling.evaluatedEntryCount}.`,
            );
          }
          if (
            parsedReceipt.budgetCeiling !== null &&
            parsedReceipt.budgetCeiling.peakUtilizationPct !== undefined &&
            parsedReceipt.budgetCeiling.peakUtilizationPct !== recheckCeiling.peakUtilizationPct
          ) {
            provenanceErrors.push(
              `Receipt budgetCeiling.peakUtilizationPct mismatch vs archive: receipt=${String(parsedReceipt.budgetCeiling.peakUtilizationPct)}, verified=${String(recheckCeiling.peakUtilizationPct)}.`,
            );
          }
        } catch (err: unknown) {
          provenanceErrors.push(
            `Failed to re-evaluate archive budget ceiling (${parsedReceipt.maxBudgetPct}%): ${formatSafeUnknownError(err)}`,
          );
        }
      }
    }
    if (
      parsedReceipt.packageName !== null &&
      archiveVerifyReport.packageName !== parsedReceipt.packageName
    ) {
      provenanceErrors.push(
        `Package name mismatch vs receipt: receipt="${parsedReceipt.packageName}", verified="${formatUntrustedValue(archiveVerifyReport.packageName)}".`,
      );
    }
    if (
      parsedReceipt.packageVersion !== null &&
      archiveVerifyReport.packageVersion !== parsedReceipt.packageVersion
    ) {
      provenanceErrors.push(
        `Package version mismatch vs receipt: receipt="${parsedReceipt.packageVersion}", verified="${formatUntrustedValue(archiveVerifyReport.packageVersion)}".`,
      );
    }

    if (parsedReceipt.pack !== null) {
      const p = parsedReceipt.pack;
      if (p.archiveSha256 !== null && p.archiveSha256 !== archiveVerifyReport.archiveSha256) {
        provenanceErrors.push(
          `Receipt pack.archiveSha256 mismatch vs verified archive: pack=${p.archiveSha256}, verified=${formatUntrustedValue(archiveVerifyReport.archiveSha256)}.`,
        );
      }
      if (
        p.aggregateSha256 !== null &&
        p.aggregateSha256 !== archiveVerifyReport.aggregateSha256
      ) {
        provenanceErrors.push(
          `Receipt pack.aggregateSha256 mismatch vs verified archive: pack=${p.aggregateSha256}, verified=${formatUntrustedValue(archiveVerifyReport.aggregateSha256)}.`,
        );
      }
      if (p.packageName !== null && p.packageName !== archiveVerifyReport.packageName) {
        provenanceErrors.push(
          `Receipt pack.packageName mismatch vs verified archive: pack="${p.packageName}", verified="${String(archiveVerifyReport.packageName)}".`,
        );
      }
      if (p.packageVersion !== null && p.packageVersion !== archiveVerifyReport.packageVersion) {
        provenanceErrors.push(
          `Receipt pack.packageVersion mismatch vs verified archive: pack="${p.packageVersion}", verified="${String(archiveVerifyReport.packageVersion)}".`,
        );
      }
      if (p.fileCount !== null && p.fileCount !== archiveVerifyReport.fileCount) {
        provenanceErrors.push(
          `Receipt pack.fileCount mismatch vs verified archive: pack=${p.fileCount}, verified=${archiveVerifyReport.fileCount}.`,
        );
      }
      if (p.archiveBytes !== null && p.archiveBytes !== archiveVerifyReport.archiveBytes) {
        provenanceErrors.push(
          `Receipt pack.archiveBytes mismatch vs verified archive: pack=${p.archiveBytes}, verified=${archiveVerifyReport.archiveBytes}.`,
        );
      }
    }

    if (parsedReceipt.verifyArchive !== null) {
      const va = parsedReceipt.verifyArchive;
      if (va.archiveSha256 !== null && va.archiveSha256 !== archiveVerifyReport.archiveSha256) {
        provenanceErrors.push(
          `Receipt verifyArchive.archiveSha256 mismatch vs verified archive: receipt=${va.archiveSha256}, verified=${archiveVerifyReport.archiveSha256}.`,
        );
      }
      if (
        va.aggregateSha256 !== null &&
        va.aggregateSha256 !== archiveVerifyReport.aggregateSha256
      ) {
        provenanceErrors.push(
          `Receipt verifyArchive.aggregateSha256 mismatch vs verified archive: receipt=${va.aggregateSha256}, verified=${String(archiveVerifyReport.aggregateSha256)}.`,
        );
      }
      if (va.packageName !== null && va.packageName !== archiveVerifyReport.packageName) {
        provenanceErrors.push(
          `Receipt verifyArchive.packageName mismatch vs verified archive: receipt="${va.packageName}", verified="${String(archiveVerifyReport.packageName)}".`,
        );
      }
      if (va.packageVersion !== null && va.packageVersion !== archiveVerifyReport.packageVersion) {
        provenanceErrors.push(
          `Receipt verifyArchive.packageVersion mismatch vs verified archive: receipt="${va.packageVersion}", verified="${String(archiveVerifyReport.packageVersion)}".`,
        );
      }
      if (va.fileCount !== null && va.fileCount !== archiveVerifyReport.fileCount) {
        provenanceErrors.push(
          `Receipt verifyArchive.fileCount mismatch vs verified archive: receipt=${va.fileCount}, verified=${archiveVerifyReport.fileCount}.`,
        );
      }
      if (va.archiveBytes !== null && va.archiveBytes !== archiveVerifyReport.archiveBytes) {
        provenanceErrors.push(
          `Receipt verifyArchive.archiveBytes mismatch vs verified archive: receipt=${va.archiveBytes}, verified=${archiveVerifyReport.archiveBytes}.`,
        );
      }
    }

    if (parsedReceipt.preflight !== null) {
      const pre = parsedReceipt.preflight;
      if (pre.buildSummaryOk === false) {
        provenanceErrors.push('Receipt preflight.buildSummary.ok is false.');
      }
      if (pre.buildSummaryReproducible === false) {
        provenanceErrors.push('Receipt preflight.buildSummary.reproducible is false.');
      }
      if (pre.buildSummaryBudgetsOk === false) {
        provenanceErrors.push('Receipt preflight.buildSummary.budgetsOk is false.');
      }
      if (
        pre.buildSummaryAggregateSha256 !== null &&
        pre.buildSummaryAggregateSha256 !== archiveVerifyReport.aggregateSha256
      ) {
        provenanceErrors.push(
          `Receipt preflight.buildSummary.aggregateSha256 mismatch vs verified archive: preflight=${pre.buildSummaryAggregateSha256}, verified=${String(archiveVerifyReport.aggregateSha256)}.`,
        );
      }
    }

    if (
      parsedReceipt.diff !== null &&
      parsedReceipt.diff.headAggregateSha256 !== null &&
      parsedReceipt.diff.headAggregateSha256 !== archiveVerifyReport.aggregateSha256
    ) {
      provenanceErrors.push(
        `Receipt diff.head.aggregateSha256 mismatch vs verified archive: diff=${parsedReceipt.diff.headAggregateSha256}, verified=${String(archiveVerifyReport.aggregateSha256)}.`,
      );
    }
  }

  // Always cross-check receipt.smoke.archive against receipt top-level hashes (and verified archive if available).
  if (parsedReceipt.smoke?.archive !== null && parsedReceipt.smoke?.archive !== undefined) {
    const sa = parsedReceipt.smoke.archive;
    if (parsedReceipt.archiveSha256 !== null && sa.archiveSha256 !== parsedReceipt.archiveSha256) {
      provenanceErrors.push(
        `Receipt smoke.archive.archiveSha256 mismatch vs receipt.archiveSha256: smoke=${sa.archiveSha256}, receipt=${parsedReceipt.archiveSha256}.`,
      );
    }
    if (
      parsedReceipt.aggregateSha256 !== null &&
      sa.aggregateSha256 !== parsedReceipt.aggregateSha256
    ) {
      provenanceErrors.push(
        `Receipt smoke.archive.aggregateSha256 mismatch vs receipt.aggregateSha256: smoke=${String(sa.aggregateSha256)}, receipt=${parsedReceipt.aggregateSha256}.`,
      );
    }
    if (
      archiveVerifyReport !== null &&
      archiveVerifyReport.ok &&
      sa.fileCount !== null &&
      sa.fileCount !== archiveVerifyReport.fileCount
    ) {
      provenanceErrors.push(
        `Receipt smoke.archive.fileCount mismatch vs verified archive: smoke=${sa.fileCount}, verified=${archiveVerifyReport.fileCount}.`,
      );
    }
  }

  const archiveVerifiedOk = archiveVerifyReport !== null && archiveVerifyReport.ok;
  const provenanceSkipped = !archiveVerifiedOk && provenanceErrors.length === 0;

  checks.push({
    id: 'provenance',
    ok: provenanceErrors.length === 0,
    status: provenanceSkipped ? 'skipped' : provenanceErrors.length === 0 ? 'passed' : 'failed',
    summary: provenanceSkipped
      ? 'SKIPPED (archive verification did not succeed)'
      : provenanceErrors.length === 0
        ? 'PASS (receipt <-> archive <-> nested stage hashes match)'
        : `FAIL (${provenanceErrors.length} provenance mismatch(es))`,
    errors: provenanceErrors,
  });
  appendErrors(allErrors, provenanceErrors);

  // Stage 6: Canonical PNG screenshots verification (in-place or relocated).
  const screenshotsSummary: ReceiptScreenshotsVerifySummary =
    bundleDirError !== null &&
    rawScreenshotsDir === null &&
    ((parsedReceipt.smoke?.screenshots ?? null) !== null || requireScreenshots)
      ? {
          checked: true,
          ok: false,
          required: requireScreenshots,
          resolvedDir: null,
          files: [],
          errors: [bundleDirError],
        }
      : verifyScreenshotsSection({
          receiptScreenshots: parsedReceipt.smoke?.screenshots ?? null,
          canonicalReceiptDir,
          canonicalBundleDir,
          rawScreenshotsDirOverride: rawScreenshotsDir,
          requireScreenshots,
        });

  checks.push({
    id: 'screenshots',
    ok: screenshotsSummary.ok,
    status: !screenshotsSummary.checked
      ? 'skipped'
      : screenshotsSummary.ok
        ? 'passed'
        : 'failed',
    summary: !screenshotsSummary.checked
      ? 'SKIPPED (receipt has no screenshots and none required)'
      : screenshotsSummary.ok
        ? `PASS (${screenshotsSummary.files.length}/3 canonical PNGs verified)`
        : `FAIL (${screenshotsSummary.errors.length} error(s))`,
    errors: screenshotsSummary.errors,
  });
  const seenAllErrors = new Set<string>(allErrors);
  for (const scErr of screenshotsSummary.errors) {
    if (!seenAllErrors.has(scErr)) {
      seenAllErrors.add(scErr);
      allErrors.push(scErr);
    }
  }

  const ok = allErrors.length === 0;
  return {
    report: {
      ok,
      resolutionMode,
      receiptPath: canonicalReceiptPath,
      bundleDir: canonicalBundleDir ?? safeRawBundleDir,
      receiptMode: parsedReceipt.mode,
      packageName: parsedReceipt.packageName,
      packageVersion: parsedReceipt.packageVersion,
      archivePath: resolvedArchivePath,
      sha256FilePath: resolvedSha256Path,
      archiveSha256: parsedReceipt.archiveSha256,
      aggregateSha256: parsedReceipt.aggregateSha256,
      smokeIncluded: smokePassed,
      archiveVerify: archiveVerifyReport,
      screenshots: screenshotsSummary,
      checks,
      durationMs: roundMs(performance.now() - start),
      errors: allErrors,
    },
    verifiedArchiveManifest: ok ? verifiedArchiveManifest : null,
    receiptSha256,
    receiptBytes,
    sha256SidecarSha256,
    sha256SidecarBytes,
  };
}

export function verifyReleaseReceiptWithManifest(
  options: VerifyReleaseReceiptOptions,
): VerifyReleaseReceiptWithManifestResult {
  return verifyReleaseReceiptInternal(options, true);
}

export function verifyReleaseReceiptWithOptionalManifest(
  options: VerifyReleaseReceiptOptions,
): VerifyReleaseReceiptWithManifestResult {
  return verifyReleaseReceiptInternal(options, false);
}

export function verifyReleaseReceipt(
  options: VerifyReleaseReceiptOptions,
): ReleaseReceiptVerifyReport {
  return verifyReleaseReceiptInternal(options, false).report;
}

export function formatVerifyReceiptUsage(): string {
  return [
    'Usage:',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/verify-receipt.ts <receipt.json> [options]',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/verify-receipt.ts --receipt <receipt.json> [options]',
    '',
    'Offline Release Bundle & Receipt Verifier:',
    '  Cryptographically validates a release:cut receipt.json, its deterministic .tar.gz archive,',
    '  .sha256 checksum sidecar, build manifest/budgets, nested stage provenance, and optional 3 PNGs.',
    '',
    'Options:',
    '  --receipt <file.json>        Explicit ReleaseCutReport receipt JSON path (mutually exclusive with positional)',
    '  --bundle-dir <dir>           Verify a relocated bundle (resolves archive/.sha256 inside <dir> and <dir>/screens)',
    '  --screenshots-dir <dir>      Override directory containing the 3 canonical smoke PNG screenshots',
    '  --require-screenshots        Fail unless receipt includes passed 3 canonical PNGs (explore, battle, final)',
    '  --require-full               Fail unless receipt.mode === "full"',
    '  --require-smoke              Fail unless the receipt smoke stage passed',
    '  --json                       Emit machine-readable ReleaseReceiptVerifyReport JSON to stdout',
    '  -h, --help                   Show this help message',
  ].join('\n');
}

const VALUE_TAKING_VERIFY_RECEIPT_FLAGS: ReadonlySet<string> = new Set([
  '--receipt',
  '--bundle-dir',
  '--screenshots-dir',
]);

function formatVerifyReceiptFiniteFixed2(value: unknown): string {
  return formatFiniteFixedNoNegZero(value, 2);
}

export function formatVerifyReceiptHumanReport(report: ReleaseReceiptVerifyReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release receipt verify report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release receipt verify report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release receipt verify report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }

  const rawScreenshots = safeReadProp(
    rawReport,
    'screenshots',
    'release receipt verify report.screenshots',
  );
  if (!isPlainObject(rawScreenshots)) {
    throw new Error(
      `Invalid release receipt verify report.screenshots "${formatUntrustedValue(rawScreenshots)}" (expected plain object).`,
    );
  }
  const shotsChecked = safeReadProp(
    rawScreenshots,
    'checked',
    'release receipt verify report.screenshots.checked',
  );
  if (typeof shotsChecked !== 'boolean') {
    throw new Error(
      `Invalid release receipt verify report.screenshots.checked "${formatUntrustedValue(shotsChecked)}" (expected boolean).`,
    );
  }
  const shotsOk = safeReadProp(
    rawScreenshots,
    'ok',
    'release receipt verify report.screenshots.ok',
  );
  if (typeof shotsOk !== 'boolean') {
    throw new Error(
      `Invalid release receipt verify report.screenshots.ok "${formatUntrustedValue(shotsOk)}" (expected boolean).`,
    );
  }
  const shotsResolvedDir = safeReadProp(
    rawScreenshots,
    'resolvedDir',
    'release receipt verify report.screenshots.resolvedDir',
  );
  const rawShotFiles = safeReadDenseArray(
    safeReadProp(rawScreenshots, 'files', 'release receipt verify report.screenshots.files'),
    'release receipt verify report.screenshots.files',
  );
  const shotFilesSnap: Array<{
    readonly kind: string;
    readonly filename: string;
    readonly actualBytes: string;
    readonly width: string;
    readonly height: string;
    readonly ok: boolean;
  }> = [];
  for (let i = 0; i < rawShotFiles.length; i += 1) {
    const rawFile: unknown = rawShotFiles[i];
    if (!isPlainObject(rawFile)) {
      throw new Error(
        `Invalid release receipt verify report.screenshots.files[${i}] "${formatUntrustedValue(rawFile)}" (expected plain object).`,
      );
    }
    const rawFileOk = safeReadProp(
      rawFile,
      'ok',
      `release receipt verify report.screenshots.files[${i}].ok`,
    );
    if (typeof rawFileOk !== 'boolean') {
      throw new Error(
        `Invalid release receipt verify report.screenshots.files[${i}].ok "${formatUntrustedValue(rawFileOk)}" (expected boolean).`,
      );
    }
    shotFilesSnap.push({
      kind: formatUntrustedValue(
        safeReadProp(rawFile, 'kind', `release receipt verify report.screenshots.files[${i}].kind`),
      ),
      filename: formatUntrustedValue(
        safeReadProp(
          rawFile,
          'filename',
          `release receipt verify report.screenshots.files[${i}].filename`,
        ),
      ),
      actualBytes: formatUntrustedValue(
        safeReadProp(
          rawFile,
          'actualBytes',
          `release receipt verify report.screenshots.files[${i}].actualBytes`,
        ),
      ),
      width: formatUntrustedValue(
        safeReadProp(rawFile, 'width', `release receipt verify report.screenshots.files[${i}].width`),
      ),
      height: formatUntrustedValue(
        safeReadProp(
          rawFile,
          'height',
          `release receipt verify report.screenshots.files[${i}].height`,
        ),
      ),
      ok: rawFileOk,
    });
  }

  const rawChecks = safeReadDenseArray(
    safeReadProp(rawReport, 'checks', 'release receipt verify report.checks'),
    'release receipt verify report.checks',
  );
  const checksSnap: Array<{
    readonly id: string;
    readonly status: unknown;
    readonly summary: string;
  }> = [];
  for (let i = 0; i < rawChecks.length; i += 1) {
    const rawCheck: unknown = rawChecks[i];
    if (!isPlainObject(rawCheck)) {
      throw new Error(
        `Invalid release receipt verify report.checks[${i}] "${formatUntrustedValue(rawCheck)}" (expected plain object).`,
      );
    }
    checksSnap.push({
      id: formatUntrustedValue(
        safeReadProp(rawCheck, 'id', `release receipt verify report.checks[${i}].id`),
      ),
      status: safeReadProp(rawCheck, 'status', `release receipt verify report.checks[${i}].status`),
      summary: formatUntrustedValue(
        safeReadProp(rawCheck, 'summary', `release receipt verify report.checks[${i}].summary`),
      ),
    });
  }

  const errorsSnap = safeReadDenseArray(
    safeReadProp(rawReport, 'errors', 'release receipt verify report.errors'),
    'release receipt verify report.errors',
  ).map((item) => formatUntrustedValue(item));

  const resModeStr = formatUntrustedValue(
    safeReadProp(rawReport, 'resolutionMode', 'release receipt verify report.resolutionMode'),
  );
  const durStr = formatVerifyReceiptFiniteFixed2(
    safeReadProp(rawReport, 'durationMs', 'release receipt verify report.durationMs'),
  );
  const receiptPathStr = formatUntrustedValue(
    safeReadProp(rawReport, 'receiptPath', 'release receipt verify report.receiptPath'),
  );
  const rawBundleDir = safeReadProp(
    rawReport,
    'bundleDir',
    'release receipt verify report.bundleDir',
  );
  const rawPkgName = safeReadProp(
    rawReport,
    'packageName',
    'release receipt verify report.packageName',
  );
  const rawPkgVer = safeReadProp(
    rawReport,
    'packageVersion',
    'release receipt verify report.packageVersion',
  );
  const rawReceiptMode = safeReadProp(
    rawReport,
    'receiptMode',
    'release receipt verify report.receiptMode',
  );
  const rawSmokeIncluded = safeReadProp(
    rawReport,
    'smokeIncluded',
    'release receipt verify report.smokeIncluded',
  );
  if (typeof rawSmokeIncluded !== 'boolean') {
    throw new Error(
      `Invalid release receipt verify report.smokeIncluded "${formatUntrustedValue(rawSmokeIncluded)}" (expected boolean).`,
    );
  }
  const rawArchivePath = safeReadProp(
    rawReport,
    'archivePath',
    'release receipt verify report.archivePath',
  );
  const rawShaPath = safeReadProp(
    rawReport,
    'sha256FilePath',
    'release receipt verify report.sha256FilePath',
  );
  const rawArchiveSha = safeReadProp(
    rawReport,
    'archiveSha256',
    'release receipt verify report.archiveSha256',
  );
  const rawAggSha = safeReadProp(
    rawReport,
    'aggregateSha256',
    'release receipt verify report.aggregateSha256',
  );

  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Receipt Verify — ${rawOk ? 'PASS' : 'FAIL'} (${resModeStr}, ${durStr} ms)`,
  );
  lines.push(`Receipt    : ${receiptPathStr}`);
  if (rawBundleDir !== null && rawBundleDir !== undefined) {
    lines.push(`Bundle Dir : ${formatUntrustedValue(rawBundleDir)}`);
  }
  if (
    rawPkgName !== null &&
    rawPkgName !== undefined &&
    rawPkgVer !== null &&
    rawPkgVer !== undefined
  ) {
    const modeLabel =
      rawReceiptMode !== null && rawReceiptMode !== undefined
        ? formatUntrustedValue(rawReceiptMode)
        : 'unknown';
    lines.push(
      `Package    : ${formatUntrustedValue(rawPkgName)}@${formatUntrustedValue(rawPkgVer)} (mode=${modeLabel}, smoke=${rawSmokeIncluded ? 'PASS' : 'NONE'})`,
    );
  }
  if (rawArchivePath !== null && rawArchivePath !== undefined) {
    lines.push(`Archive    : ${formatUntrustedValue(rawArchivePath)}`);
  }
  if (rawShaPath !== null && rawShaPath !== undefined) {
    lines.push(`Checksum   : ${formatUntrustedValue(rawShaPath)}`);
  }
  if (rawArchiveSha !== null && rawArchiveSha !== undefined) {
    lines.push(`ArchiveSHA : ${formatUntrustedValue(rawArchiveSha)}`);
  }
  if (rawAggSha !== null && rawAggSha !== undefined) {
    lines.push(`BuildSHA   : ${formatUntrustedValue(rawAggSha)}`);
  }
  if (shotsChecked) {
    const dirLabel =
      shotsResolvedDir !== null && shotsResolvedDir !== undefined
        ? formatUntrustedValue(shotsResolvedDir)
        : 'unresolved';
    lines.push(
      `Screenshots: ${shotsOk ? 'PASS' : 'FAIL'} (${shotFilesSnap.length}/3, dir=${dirLabel})`,
    );
    for (const file of shotFilesSnap) {
      lines.push(
        `  - ${file.kind.padEnd(8)} ${file.filename} (${file.actualBytes} B, ${file.width}x${file.height}, ${file.ok ? 'OK' : 'FAIL'})`,
      );
    }
  }
  lines.push('');

  let maxIdLen = 14;
  for (const check of checksSnap) {
    if (check.id.length > maxIdLen) {
      maxIdLen = check.id.length;
    }
  }
  const idWidth = maxIdLen + 2;
  for (const check of checksSnap) {
    const tag = check.status === 'passed' ? 'PASS' : check.status === 'failed' ? 'FAIL' : 'SKIP';
    lines.push(`  [${tag}] ${check.id.padEnd(idWidth)} ${check.summary}`);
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
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_VERIFY_RECEIPT_FLAGS);

  try {
    const options = parseVerifyReceiptCliArgs(rawArgs, process.cwd());
    if (options.help) {
      process.stdout.write(`${formatVerifyReceiptUsage()}\n`);
      return;
    }

    const report = verifyReleaseReceipt({
      receiptPath: options.receiptPath!,
      bundleDir: options.bundleDir,
      screenshotsDir: options.screenshotsDir,
      requireScreenshots: options.requireScreenshots,
      requireFull: options.requireFull,
      requireSmoke: options.requireSmoke,
    });

    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatVerifyReceiptHumanReport(report)}\n`);
    }

    if (!report.ok) {
      process.exitCode = 1;
    }
  } catch (err: unknown) {
    const message = formatSafeUnknownError(err);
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
