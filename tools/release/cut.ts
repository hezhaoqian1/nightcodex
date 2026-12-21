import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  assertOptionalAbortSignal,
  assertSafeOutDir,
  createMarkdownHostPathRedactor,
  evaluateBuildBudgets,
  evaluateBudgetUtilizationCeiling,
  findForbiddenSymlinkAncestor,
  formatFiniteFixedNoNegZero,
  formatUnknownError as formatSafeUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  parseMaxBudgetPct,
  readRegularFileSafeBounded,
  safeReadDenseArray,
  safeReadProp,
  validateCliArgv,
  wantsJsonFlagFromRawArgs,
  type BuildManifest,
  type BudgetUtilizationCeilingEvaluation,
} from './build';
import {
  bundleReleaseArtifacts,
  type BundledArtifactRecord,
  type ReleaseBundleReport,
} from './bundle';
import {
  formatDiffMarkdownReport,
  runReleaseDiff,
  validateBuildManifest,
  type ReleaseDiffReport,
} from './diff';
import {
  formatDoctorMarkdownReport,
  runReleaseDoctor,
  type ReleaseDoctorReport,
} from './doctor';
import {
  packReleaseArchive,
  verifyAndReadReleaseArchive,
  verifyReleaseArchive,
  type ReleasePackReport,
  type ReleaseVerifyReport,
  type VerifiedArchiveManifestInfo,
} from './pack';
import {
  runReleasePreflight,
  type PreflightMode,
  type ReleasePreflightReport,
} from './preflight';
import type { PreviewSmokeReport, PreviewSmokeRunOptions } from './preview-smoke';
import { verifyReleaseReceipt, type ReleaseReceiptVerifyReport } from './verify-receipt';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

export const DEFAULT_CUT_SMOKE_PORT = 16780;
export const DEFAULT_CUT_SMOKE_SEED = 42;
export const DEFAULT_CUT_SMOKE_FLOORS = 5;
export const DEFAULT_CUT_SMOKE_SUBPATH = '/nightcodex/v0.1.0/';

const BUILD_MANIFEST_FILENAME = 'build-manifest.json';
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const WINDOWS_RESERVED_ARCHIVE_BASENAME_RE =
  /^(?:(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(?:\.|$)|conin\$|conout\$)/i;
const INVALID_ARCHIVE_FILENAME_CHARS_RE = /[\x00-\x1f\x7f<>:"/\\|?*]/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const PROTECTED_SCREENSHOT_REPO_ENTRIES: ReadonlySet<string> = new Set([
  'src',
  'tests',
  'tools',
  'node_modules',
  '.git',
  'package.json',
  'package-lock.json',
  'index.html',
  'vite.config.ts',
  'vitest.config.ts',
  'tsconfig.json',
]);

export type CutStageId = 'doctor' | 'preflight' | 'pack' | 'verify-archive' | 'diff' | 'smoke';
export type CutStepStatus = 'passed' | 'failed' | 'skipped';

export interface CutCliOptions {
  readonly mode: PreflightMode;
  readonly doctor: boolean;
  readonly requireCleanGit: boolean;
  readonly maxBudgetPct: number | null;
  readonly outDir: string;
  readonly releaseDir: string | null;
  readonly outFile: string | null;
  readonly reportOut: string | null;
  readonly summaryOut: string | null;
  readonly verifyReceipt: boolean;
  readonly bundleOut: string | null;
  readonly bundleForce: boolean;
  readonly testWorkers: number;
  readonly diffBase: string | null;
  readonly failOnBudget: boolean;
  readonly maxJsRawDeltaKb: number | null;
  readonly maxJsGzipDeltaKb: number | null;
  readonly smoke: boolean;
  readonly smokePort: number;
  readonly smokeSeed: number;
  readonly smokeFloors: number;
  readonly smokeSubpath: string;
  readonly smokeScreenshotsDir: string | null;
  readonly skipDevParity: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

export interface ReleaseCutRunners {
  readonly runDoctor?: typeof runReleaseDoctor;
  readonly runPreflight?: typeof runReleasePreflight;
  readonly packArchive?: typeof packReleaseArchive;
  readonly verifyArchive?: typeof verifyReleaseArchive;
  readonly runDiff?: typeof runReleaseDiff;
  readonly runSmoke?: (options: PreviewSmokeRunOptions) => Promise<PreviewSmokeReport>;
  readonly verifyReceipt?: typeof verifyReleaseReceipt;
  readonly bundleArtifacts?: typeof bundleReleaseArtifacts;
}

export interface RunReleaseCutOptions {
  readonly mode?: PreflightMode;
  readonly doctor?: boolean;
  readonly requireCleanGit?: boolean;
  readonly maxBudgetPct?: number | null;
  readonly outDir?: string;
  readonly releaseDir?: string | null;
  readonly outFile?: string | null;
  readonly reportOut?: string | null;
  readonly summaryOut?: string | null;
  readonly verifyReceipt?: boolean;
  readonly bundleOut?: string | null;
  readonly bundleForce?: boolean;
  readonly testWorkers?: number;
  readonly diffBase?: string | null;
  readonly failOnBudget?: boolean;
  readonly maxJsRawDeltaKb?: number | null;
  readonly maxJsGzipDeltaKb?: number | null;
  readonly smoke?: boolean;
  readonly smokePort?: number;
  readonly smokeSeed?: number;
  readonly smokeFloors?: number;
  readonly smokeSubpath?: string;
  readonly smokeScreenshotsDir?: string | null;
  readonly skipDevParity?: boolean;
  readonly runners?: ReleaseCutRunners;
}

export interface CutStepRecord {
  readonly id: CutStageId;
  readonly label: string;
  readonly status: CutStepStatus;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly errors: readonly string[];
}

export interface ReleaseCutBundleSummary {
  readonly ok: boolean;
  readonly outDir: string;
  readonly receiptPath: string;
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly releaseNotesPath: string;
  readonly sha256SumsPath: string;
  readonly screensDir: string | null;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly receiptMode: PreflightMode;
  readonly archiveSha256: string;
  readonly aggregateSha256: string;
  readonly archiveBytes: number;
  readonly archiveFileCount: number;
  readonly budgetsOk: boolean;
  readonly smokeIncluded: boolean;
  readonly screenshotCount: number;
  readonly sha256SumsSha256: string;
  readonly artifactCount: number;
  readonly verifiedManifestFileCount: number;
  readonly artifacts: readonly BundledArtifactRecord[];
  readonly durationMs: number;
  readonly errors: readonly string[];
}

export interface ReleaseCutReport {
  readonly ok: boolean;
  readonly mode: PreflightMode;
  readonly repoRoot: string;
  readonly outDir: string;
  readonly releaseDir: string | null;
  readonly outFile: string | null;
  readonly reportOutPath: string | null;
  readonly summaryOutPath?: string | null;
  readonly bundleOut?: string | null;
  readonly archivePath: string | null;
  readonly sha256FilePath: string | null;
  readonly archiveSha256: string | null;
  readonly aggregateSha256: string | null;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly wallDurationMs: number;
  readonly steps: readonly CutStepRecord[];
  readonly doctor?: ReleaseDoctorReport | null;
  readonly maxBudgetPct?: number | null;
  readonly budgetCeiling?: BudgetUtilizationCeilingEvaluation | null;
  readonly preflight: ReleasePreflightReport | null;
  readonly pack: ReleasePackReport | null;
  readonly verifyArchive: ReleaseVerifyReport | null;
  readonly diff: ReleaseDiffReport | null;
  readonly smoke: PreviewSmokeReport | null;
  readonly receiptVerification?: ReleaseReceiptVerifyReport | null;
  readonly bundle?: ReleaseCutBundleSummary | null;
  readonly failureReasons: readonly string[];
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function roundMs(ms: number): number {
  return normalizeZero(Math.round(ms * 100) / 100);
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

function nonEmptyString(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function formatUnknownError(err: unknown): string {
  return formatSafeUnknownError(err);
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

function safeRealpath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  try {
    return resolveStrictRealpath(resolved);
  } catch {
    return resolved;
  }
}

function resolveStrictRealpath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  return typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(resolved)
    : fs.realpathSync(resolved);
}

function resolveCanonicalThroughExistingAncestor(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  const missingSegments: string[] = [];
  let cursor = resolved;
  for (;;) {
    let ancestorStat: fs.Stats | null = null;
    try {
      ancestorStat = fs.lstatSync(cursor);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOTDIR') {
        throw new Error(`Existing ancestor of "${inputPath}" is not a directory.`);
      }
      if (code !== 'ENOENT') {
        throw err;
      }
    }

    if (ancestorStat !== null) {
      let realAncestor: string;
      try {
        realAncestor = resolveStrictRealpath(cursor);
      } catch (err: unknown) {
        if (ancestorStat.isSymbolicLink()) {
          throw new Error(`Unresolvable symbolic link ancestor "${cursor}" of "${inputPath}".`);
        }
        const msg = formatUnknownError(err);
        throw new Error(
          `Unable to resolve canonical path for ancestor "${cursor}" of "${inputPath}": ${msg}`,
        );
      }

      if (missingSegments.length > 0) {
        let realStat: fs.Stats;
        try {
          realStat = fs.statSync(realAncestor);
        } catch (err: unknown) {
          const msg = formatUnknownError(err);
          throw new Error(
            `Unable to inspect resolved ancestor "${cursor}" of "${inputPath}": ${msg}`,
          );
        }
        if (!realStat.isDirectory()) {
          throw new Error(
            `Existing ancestor "${realAncestor}" of "${inputPath}" is not a directory.`,
          );
        }
        return path.join(realAncestor, ...missingSegments.reverse());
      }
      return realAncestor;
    }

    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    missingSegments.push(path.basename(cursor));
    cursor = parent;
  }
}

function assertSafeArchiveTargetFile(targetPath: string, label: string): void {
  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(targetPath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return;
    }
    const msg = formatUnknownError(err);
    throw new Error(`Refusing ${label} "${targetPath}": cannot inspect target (${msg}).`);
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing ${label} "${targetPath}": target must not be a symbolic link.`);
  }
  if (!stat.isFile()) {
    throw new Error(
      `Refusing ${label} "${targetPath}": target already exists and is a directory or non-regular file.`,
    );
  }
}

function assertValidArchiveFilename(basename: string): void {
  if (
    !basename.toLowerCase().endsWith('.tar.gz') ||
    basename.length <= '.tar.gz'.length ||
    basename.trim() !== basename ||
    basename.endsWith('.') ||
    INVALID_ARCHIVE_FILENAME_CHARS_RE.test(basename) ||
    WINDOWS_RESERVED_ARCHIVE_BASENAME_RE.test(basename)
  ) {
    throw new Error(
      `Invalid output archive filename "${basename}": must be a clean filename ending with ".tar.gz".`,
    );
  }
}

function assertValidReportJsonFilename(basename: string): void {
  if (
    !basename.toLowerCase().endsWith('.json') ||
    basename.length <= '.json'.length ||
    basename.trim() !== basename ||
    basename.endsWith('.') ||
    INVALID_ARCHIVE_FILENAME_CHARS_RE.test(basename) ||
    WINDOWS_RESERVED_ARCHIVE_BASENAME_RE.test(basename)
  ) {
    throw new Error(
      `Invalid release report filename "${basename}": must be a clean filename ending with ".json".`,
    );
  }
}

function assertRawArchiveOutNotDirPath(raw: string): void {
  const trimmed = raw.trim();
  if (
    raw.endsWith('/') ||
    raw.endsWith('\\') ||
    /(?:^|[/\\])\.\.?$/.test(trimmed)
  ) {
    throw new Error(
      `Invalid archive output --out path "${raw}": must target a ".tar.gz" file, not a directory.`,
    );
  }
}

function isCleanPngFilename(basename: string): boolean {
  return (
    basename.toLowerCase().endsWith('.png') &&
    basename.length > '.png'.length &&
    basename.trim() === basename &&
    !basename.endsWith('.') &&
    !INVALID_ARCHIVE_FILENAME_CHARS_RE.test(basename) &&
    !WINDOWS_RESERVED_ARCHIVE_BASENAME_RE.test(basename)
  );
}

function assertRawReportOutNotDirPath(raw: string): void {
  const trimmed = raw.trim();
  if (
    raw.endsWith('/') ||
    raw.endsWith('\\') ||
    /(?:^|[/\\])\.\.?$/.test(trimmed)
  ) {
    throw new Error(
      `Invalid release report --report-out path "${raw}": must target a ".json" file, not a directory.`,
    );
  }
}

function assertValidSummaryMarkdownFilename(basename: string): void {
  const stem = basename.slice(0, -'.md'.length);
  if (
    !basename.toLowerCase().endsWith('.md') ||
    basename.length <= '.md'.length ||
    stem.trim().length === 0 ||
    basename.trim() !== basename ||
    basename.endsWith('.') ||
    INVALID_ARCHIVE_FILENAME_CHARS_RE.test(basename) ||
    WINDOWS_RESERVED_ARCHIVE_BASENAME_RE.test(basename)
  ) {
    throw new Error(
      `Invalid release summary filename "${basename}": must be a clean filename ending with ".md".`,
    );
  }
}

function assertRawSummaryOutNotDirPath(raw: string): void {
  const trimmed = raw.trim();
  if (
    raw.endsWith('/') ||
    raw.endsWith('\\') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('\\') ||
    /(?:^|[/\\])\.\.?$/.test(trimmed)
  ) {
    throw new Error(
      `Invalid release summary --summary-out path "${raw}": must target a ".md" file, not a directory.`,
    );
  }
}

function assertNoForbiddenSymlinkAncestorForSummaryOut(
  targetPath: string,
  displayPath: string,
): void {
  const ancestorCheck = findForbiddenSymlinkAncestor(targetPath);
  if (ancestorCheck.kind === 'symlink') {
    throw new Error(
      `Refusing release summary --summary-out "${displayPath}": traverses forbidden symbolic link/junction ancestor "${ancestorCheck.ancestor}".`,
    );
  }
  if (ancestorCheck.kind === 'error') {
    throw new Error(
      `Refusing release summary --summary-out "${displayPath}": failed ancestor inspection at "${ancestorCheck.ancestor}": ${ancestorCheck.message}`,
    );
  }
}

function assertSafeWindowsDirSegments(rawOrResolved: string, displayLabel: string, flag: string): void {
  if (process.platform !== 'win32') {
    return;
  }
  if (/^[/\\]{2}/.test(rawOrResolved)) {
    throw new Error(
      `Refusing ${flag} "${displayLabel}": Windows device, NT, extended-length, and UNC network path prefixes are forbidden.`,
    );
  }
  if (/^[A-Za-z]:(?![/\\])/.test(rawOrResolved)) {
    throw new Error(
      `Refusing ${flag} "${displayLabel}": Windows drive-relative paths are forbidden.`,
    );
  }
  const parsed = path.parse(rawOrResolved);
  const remainder = rawOrResolved.slice(parsed.root.length);
  const rawSegments = remainder.split(/[/\\]+/).filter((seg) => seg.length > 0);
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..') {
      continue;
    }
    if (seg.trim().length === 0) {
      throw new Error(
        `Refusing ${flag} "${displayLabel}": whitespace-only path segment is forbidden on Windows.`,
      );
    }
    if (/[.\s]$/.test(seg)) {
      throw new Error(
        `Refusing ${flag} "${displayLabel}": path segment "${seg}" ending with a dot or whitespace is forbidden on Windows.`,
      );
    }
    if (seg.includes(':')) {
      throw new Error(
        `Refusing ${flag} "${displayLabel}": colon/NTFS stream in segment "${seg}" is forbidden on Windows.`,
      );
    }
    if (/[<>"|?*]/.test(seg)) {
      throw new Error(
        `Refusing ${flag} "${displayLabel}": illegal Windows character in segment "${seg}" is forbidden.`,
      );
    }
    if (WINDOWS_RESERVED_ARCHIVE_BASENAME_RE.test(seg)) {
      throw new Error(
        `Refusing ${flag} "${displayLabel}": Windows reserved device name "${seg}" is forbidden.`,
      );
    }
  }
}

function assertSafeSmokeScreenshotsDir(rawDir: string, resolvedRepoRoot: string): string {
  if (
    typeof rawDir !== 'string' ||
    rawDir.trim().length === 0 ||
    /[\x00-\x1f\x7f]/.test(rawDir)
  ) {
    throw new Error('Option --smoke-screenshots-dir requires a non-empty valid path.');
  }
  assertSafeWindowsDirSegments(rawDir, rawDir, '--smoke-screenshots-dir');

  const resolvedDir = path.resolve(resolvedRepoRoot, rawDir);
  assertSafeWindowsDirSegments(resolvedDir, resolvedDir, '--smoke-screenshots-dir');

  let existingStat: fs.Stats | null = null;
  try {
    existingStat = fs.lstatSync(resolvedDir);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${resolvedDir}": path traverses through an ancestor that is not a directory.`,
      );
    }
    if (code !== 'ENOENT') {
      const msg = formatUnknownError(err);
      throw new Error(`Refusing --smoke-screenshots-dir "${resolvedDir}": cannot inspect path (${msg}).`);
    }
  }

  if (existingStat !== null) {
    if (existingStat.isSymbolicLink()) {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${resolvedDir}": target must not be a symbolic link.`,
      );
    }
    if (!existingStat.isDirectory()) {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${resolvedDir}": path already exists and is not a regular directory.`,
      );
    }
  }

  let canonicalDir: string;
  try {
    canonicalDir = resolveCanonicalThroughExistingAncestor(resolvedDir);
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`Refusing --smoke-screenshots-dir "${resolvedDir}": ${msg}`);
  }
  assertSafeWindowsDirSegments(canonicalDir, resolvedDir, '--smoke-screenshots-dir');
  const canonicalRepoRoot = resolveCanonicalThroughExistingAncestor(resolvedRepoRoot);

  for (const candidate of [resolvedDir, canonicalDir]) {
    if (pathsEqual(path.parse(candidate).root, candidate)) {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${resolvedDir}": cannot target a filesystem root.`,
      );
    }
    if (
      isSameOrSubpath(candidate, resolvedRepoRoot) ||
      isSameOrSubpath(candidate, canonicalRepoRoot)
    ) {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${resolvedDir}": cannot target repository root or an ancestor of repository root.`,
      );
    }
  }

  if (isStrictSubpath(canonicalRepoRoot, canonicalDir)) {
    const relPosix = path.relative(canonicalRepoRoot, canonicalDir).split(path.sep).join('/');
    const topSegment = relPosix.split('/').filter((seg) => seg.length > 0)[0];
    if (topSegment === undefined || topSegment === '.' || topSegment === '..') {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${resolvedDir}": invalid relative path inside repository.`,
      );
    }
    const topLower = topSegment.toLowerCase();
    if (PROTECTED_SCREENSHOT_REPO_ENTRIES.has(topLower) || topLower.startsWith('.git')) {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${resolvedDir}": protected repository path "${topSegment}" is forbidden.`,
      );
    }
  }

  return canonicalDir;
}

function getTrustedBundleAncestorRoots(extraRoot?: string): readonly string[] {
  const rawRoots: string[] =
    process.platform === 'darwin'
      ? [os.tmpdir(), REPO_ROOT, '/tmp', '/var/tmp']
      : [os.tmpdir(), REPO_ROOT];
  if (extraRoot !== undefined) {
    rawRoots.push(extraRoot);
  }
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
  return out;
}

function assertNoForbiddenSymlinkAncestorForBundleOut(
  resolvedBundleOut: string,
  resolvedRepoRoot: string,
): void {
  const resolvedTarget = path.resolve(resolvedBundleOut);
  const trustedRoots = getTrustedBundleAncestorRoots(resolvedRepoRoot);
  const containingTrustedRoots = trustedRoots.filter((root) =>
    isSameOrSubpath(root, resolvedTarget),
  );

  // Collect strictly ancestor directories bottom-up as pure strings (zero fs I/O),
  // stopping at any containing trusted root or filesystem root, then inspect top-down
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
      if (code === 'ENOENT') {
        return;
      }
      if (code === 'ENOTDIR') {
        throw new Error(
          `Refusing --bundle-out "${resolvedBundleOut}": ancestor "${ancestor}" traverses a non-directory entry.`,
        );
      }
      throw new Error(
        `Refusing --bundle-out "${resolvedBundleOut}": failed ancestor inspection at "${ancestor}": ${formatUnknownError(err)}`,
      );
    }

    if (stat.isSymbolicLink()) {
      throw new Error(
        `Refusing --bundle-out "${resolvedBundleOut}": traverses forbidden symbolic link/junction ancestor "${ancestor}".`,
      );
    }
    if (!stat.isDirectory()) {
      throw new Error(
        `Refusing --bundle-out "${resolvedBundleOut}": ancestor "${ancestor}" is not a directory.`,
      );
    }
  }
}

function anyPathsOverlap(aList: readonly string[], bList: readonly string[]): boolean {
  for (const a of aList) {
    for (const b of bList) {
      if (pathsOverlap(a, b)) {
        return true;
      }
    }
  }
  return false;
}

function toCutBundleSummary(
  bundleReport: ReleaseBundleReport,
  overrideOk?: boolean,
  overrideErrors?: readonly string[],
): ReleaseCutBundleSummary {
  return {
    ok: overrideOk ?? bundleReport.ok,
    outDir: bundleReport.outDir,
    receiptPath: bundleReport.receiptPath,
    archivePath: bundleReport.archivePath,
    sha256FilePath: bundleReport.sha256FilePath,
    releaseNotesPath: bundleReport.releaseNotesPath,
    sha256SumsPath: bundleReport.sha256SumsPath,
    screensDir: bundleReport.screensDir,
    packageName: bundleReport.packageName,
    packageVersion: bundleReport.packageVersion,
    receiptMode: bundleReport.receiptMode,
    archiveSha256: bundleReport.archiveSha256,
    aggregateSha256: bundleReport.aggregateSha256,
    archiveBytes: bundleReport.archiveBytes,
    archiveFileCount: bundleReport.archiveFileCount,
    budgetsOk: bundleReport.budgetsOk,
    smokeIncluded: bundleReport.smokeIncluded,
    screenshotCount: bundleReport.screenshotCount,
    sha256SumsSha256: bundleReport.sha256SumsSha256,
    artifactCount: bundleReport.artifacts.length,
    verifiedManifestFileCount: bundleReport.manifestVerification.verifiedFileCount,
    artifacts: bundleReport.artifacts,
    durationMs: bundleReport.durationMs,
    errors: overrideErrors ?? bundleReport.errors,
  };
}

function writeCutReportAtomic(
  targetPath: string,
  expectedCanonicalParent: string,
  report: ReleaseCutReport,
  repoRoot: string,
): void {
  const reportBasename = path.basename(targetPath);
  assertValidReportJsonFilename(reportBasename);
  const parentDir = path.dirname(targetPath);
  const safeParentDir = assertSafeOutDir(parentDir, repoRoot);
  const preMkdirCanonicalParent = resolveCanonicalThroughExistingAncestor(safeParentDir);
  if (!pathsEqual(preMkdirCanonicalParent, expectedCanonicalParent)) {
    throw new Error(
      `Refusing release report --report-out "${targetPath}": canonical parent directory changed before write.`,
    );
  }

  fs.mkdirSync(preMkdirCanonicalParent, { recursive: true });
  const postMkdirSafe = assertSafeOutDir(preMkdirCanonicalParent, repoRoot);
  const postMkdirCanonical = resolveStrictRealpath(postMkdirSafe);
  if (!pathsEqual(postMkdirCanonical, expectedCanonicalParent)) {
    throw new Error(
      `Refusing release report --report-out "${targetPath}": canonical parent directory changed during write.`,
    );
  }
  const canonicalFinalPath = path.join(postMkdirCanonical, reportBasename);
  assertSafeArchiveTargetFile(canonicalFinalPath, 'release report --report-out');

  const payload = `${JSON.stringify(report, null, 2)}\n`;
  const nonce = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(postMkdirCanonical, `.tmp-cut-report-${process.pid}-${nonce}.json`);

  let renamed = false;
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', flag: 'wx' });
    const tmpStat = fs.lstatSync(tmpPath);
    if (tmpStat.isSymbolicLink() || !tmpStat.isFile()) {
      throw new Error(`Refusing release report temp file "${tmpPath}": not a regular file.`);
    }
    assertSafeArchiveTargetFile(canonicalFinalPath, 'release report --report-out');
    fs.renameSync(tmpPath, canonicalFinalPath);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup of temp file on write/rename failure.
      }
    }
  }

  const writtenStat = fs.lstatSync(canonicalFinalPath);
  if (writtenStat.isSymbolicLink() || !writtenStat.isFile()) {
    throw new Error(
      `Post-write verification failed for release report "${canonicalFinalPath}": not a regular file.`,
    );
  }
}

function writeCutSummaryAtomic(
  targetPath: string,
  expectedCanonicalParent: string,
  markdownContent: string,
  repoRoot: string,
): void {
  const summaryBasename = path.basename(targetPath);
  assertValidSummaryMarkdownFilename(summaryBasename);
  assertNoForbiddenSymlinkAncestorForSummaryOut(targetPath, targetPath);

  const parentDir = path.dirname(targetPath);
  const safeParentDir = assertSafeOutDir(parentDir, repoRoot);
  const preMkdirCanonicalParent = resolveCanonicalThroughExistingAncestor(safeParentDir);
  if (!pathsEqual(preMkdirCanonicalParent, expectedCanonicalParent)) {
    throw new Error(
      `Refusing release summary --summary-out "${targetPath}": canonical parent directory changed before write.`,
    );
  }
  assertNoForbiddenSymlinkAncestorForSummaryOut(
    path.join(preMkdirCanonicalParent, summaryBasename),
    targetPath,
  );

  fs.mkdirSync(preMkdirCanonicalParent, { recursive: true });
  assertNoForbiddenSymlinkAncestorForSummaryOut(targetPath, targetPath);
  assertNoForbiddenSymlinkAncestorForSummaryOut(
    path.join(preMkdirCanonicalParent, summaryBasename),
    targetPath,
  );

  const postMkdirSafe = assertSafeOutDir(preMkdirCanonicalParent, repoRoot);
  const postMkdirCanonical = resolveStrictRealpath(postMkdirSafe);
  if (!pathsEqual(postMkdirCanonical, expectedCanonicalParent)) {
    throw new Error(
      `Refusing release summary --summary-out "${targetPath}": canonical parent directory changed during write.`,
    );
  }
  const canonicalFinalPath = path.join(postMkdirCanonical, summaryBasename);
  assertSafeArchiveTargetFile(canonicalFinalPath, 'release summary --summary-out');

  const payload = markdownContent.endsWith('\n') ? markdownContent : `${markdownContent}\n`;
  const nonce = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(postMkdirCanonical, `.tmp-cut-summary-${process.pid}-${nonce}.md`);

  let renamed = false;
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', flag: 'wx' });
    const tmpStat = fs.lstatSync(tmpPath);
    if (tmpStat.isSymbolicLink() || !tmpStat.isFile()) {
      throw new Error(`Refusing release summary temp file "${tmpPath}": not a regular file.`);
    }
    assertSafeArchiveTargetFile(canonicalFinalPath, 'release summary --summary-out');
    fs.renameSync(tmpPath, canonicalFinalPath);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup of temp file on write/rename failure.
      }
    }
  }

  const writtenStat = fs.lstatSync(canonicalFinalPath);
  if (writtenStat.isSymbolicLink() || !writtenStat.isFile()) {
    throw new Error(
      `Post-write verification failed for release summary "${canonicalFinalPath}": not a regular file.`,
    );
  }
}

function sanitizePackageSegment(raw: string, label: string): string {
  const trimmed = raw.trim();
  const safe = trimmed.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (safe.length === 0 || safe === '.' || safe === '..') {
    throw new Error(`Invalid ${label} "${raw}" for archive filename.`);
  }
  return safe;
}

function isValidSubpathPrefix(subpath: string): boolean {
  if (
    subpath.length <= 1 ||
    !subpath.startsWith('/') ||
    !subpath.endsWith('/') ||
    subpath.includes('\0') ||
    subpath.includes('\\') ||
    subpath.includes('?') ||
    subpath.includes('#') ||
    /\s/.test(subpath) ||
    /%2f|%5c/i.test(subpath)
  ) {
    return false;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(subpath);
  } catch {
    return false;
  }

  if (
    !decoded.startsWith('/') ||
    !decoded.endsWith('/') ||
    decoded.includes('\0') ||
    decoded.includes('\\') ||
    decoded.includes('?') ||
    decoded.includes('#') ||
    decoded.includes('..') ||
    /\s/.test(decoded)
  ) {
    return false;
  }

  const rawInner = subpath.slice(1, -1);
  const decodedInner = decoded.slice(1, -1);
  if (rawInner.length === 0 || decodedInner.length === 0) {
    return false;
  }

  for (const segment of rawInner.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return false;
    }
  }
  for (const segment of decodedInner.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..' || segment.includes(':')) {
      return false;
    }
  }

  return true;
}

function parseTestWorkersArg(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid --test-workers="${raw}" (expected integer 1 or 2).`);
  }
  const parsed = Number(trimmed);
  if (parsed !== 1 && parsed !== 2) {
    throw new Error(`Invalid --test-workers="${raw}" (expected integer 1 or 2).`);
  }
  return parsed;
}

function parseNonNegFiniteNumberArg(raw: string, flag: string): number {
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

function parseStrictBoundedIntArg(raw: string, flag: string, min: number, max: number): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${flag}="${raw}" (expected integer in [${min}, ${max}]).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${flag}="${raw}" (expected integer in [${min}, ${max}]).`);
  }
  return parsed;
}

function parseStrictNonNegIntArg(raw: string, flag: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${flag}="${raw}" (expected non-negative safe integer).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${flag}="${raw}" (expected non-negative safe integer).`);
  }
  return parsed;
}

function assertNoForbiddenWindowsPrefix(raw: string, flag: string): void {
  if (process.platform !== 'win32') {
    return;
  }
  if (/^[/\\]{2}/.test(raw)) {
    throw new Error(
      `Refusing ${flag} "${raw}": Windows device, NT, extended-length, and UNC network path prefixes are forbidden.`,
    );
  }
  if (/^[A-Za-z]:(?![/\\])/.test(raw)) {
    throw new Error(`Refusing ${flag} "${raw}": Windows drive-relative paths are forbidden.`);
  }
}

function validatePathValue(raw: string, flag: string): string {
  if (
    raw.trim().length === 0 ||
    raw.trimStart().startsWith('-') ||
    CONTROL_CHARS_RE.test(raw)
  ) {
    throw new Error(`Option ${flag} requires a non-empty valid path.`);
  }
  assertSafeWindowsDirSegments(raw, raw, flag);
  const resolved = path.resolve(process.cwd(), raw);
  assertSafeWindowsDirSegments(resolved, raw, flag);
  return resolved;
}

function resolveSafeCutRepoRoot(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawRepoRoot)
  ) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertSafeWindowsDirSegments(rawRepoRoot, rawRepoRoot, 'repoRoot');
  const resolved = path.resolve(rawRepoRoot);
  assertSafeWindowsDirSegments(resolved, rawRepoRoot, 'repoRoot');
  if (pathsEqual(path.parse(resolved).root, resolved)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

export function parseCutCliArgs(
  argv: readonly string[],
  repoRoot: string = REPO_ROOT,
): CutCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedRepoRoot = resolveSafeCutRepoRoot(repoRoot);

  let mode: PreflightMode = 'full';
  let sawFast = false;
  let sawFull = false;
  let doctor = false;
  let sawDoctor = false;
  let requireCleanGit = false;
  let sawRequireCleanGit = false;
  let maxBudgetPct: number | null = null;
  let sawMaxBudgetPct = false;

  let outDir = path.join(resolvedRepoRoot, 'dist');
  let sawOutDir = false;

  let releaseDir: string | null = null;
  let sawReleaseDir = false;

  let outFile: string | null = null;
  let sawOutFile = false;

  let reportOut: string | null = null;
  let sawReportOut = false;
  let summaryOut: string | null = null;
  let sawSummaryOut = false;
  let verifyReceipt = false;
  let sawVerifyReceipt = false;
  let bundleOut: string | null = null;
  let sawBundleOut = false;
  let bundleForce = false;
  let sawBundleForce = false;

  let testWorkers = 2;
  let sawTestWorkers = false;

  let diffBase: string | null = null;
  let sawDiffBase = false;
  let failOnBudget = false;
  let maxJsRawDeltaKb: number | null = null;
  let sawMaxJsRawDeltaKb = false;
  let maxJsGzipDeltaKb: number | null = null;
  let sawMaxJsGzipDeltaKb = false;

  let smoke = false;
  let smokePort = DEFAULT_CUT_SMOKE_PORT;
  let sawSmokePort = false;
  let smokeSeed = DEFAULT_CUT_SMOKE_SEED;
  let sawSmokeSeed = false;
  let smokeFloors = DEFAULT_CUT_SMOKE_FLOORS;
  let sawSmokeFloors = false;
  let smokeSubpath = DEFAULT_CUT_SMOKE_SUBPATH;
  let sawSmokeSubpath = false;
  let smokeScreenshotsDir: string | null = null;
  let sawSmokeScreenshotsDir = false;
  let skipDevParity = false;

  let json = false;
  let help = false;

  const consumePathArg = (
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
      throw new Error(`Option ${flag} requires a non-empty valid path.`);
    }
    assertSafeWindowsDirSegments(next, next, flag);
    const resolved = path.resolve(process.cwd(), next);
    assertSafeWindowsDirSegments(resolved, next, flag);
    return {
      resolved,
      nextIdx: idx + 1,
    };
  };

  const consumeRawArg = (
    flag: string,
    idx: number,
    expectation: string,
  ): { readonly value: string; readonly nextIdx: number } => {
    const next = validatedArgv[idx + 1];
    if (next === undefined || next.trim().length === 0) {
      throw new Error(`Option ${flag} requires ${expectation}.`);
    }
    return { value: next, nextIdx: idx + 1 };
  };

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;

    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--fast') {
      sawFast = true;
      mode = 'fast';
    } else if (arg === '--full') {
      sawFull = true;
      mode = 'full';
    } else if (arg === '--doctor') {
      if (sawDoctor) {
        throw new Error('Duplicate --doctor option.');
      }
      doctor = true;
      sawDoctor = true;
    } else if (arg === '--require-clean-git') {
      if (sawRequireCleanGit) {
        throw new Error('Duplicate --require-clean-git option.');
      }
      requireCleanGit = true;
      sawRequireCleanGit = true;
    } else if (arg === '--max-budget-pct') {
      if (sawMaxBudgetPct) {
        throw new Error('Duplicate --max-budget-pct option.');
      }
      const { value, nextIdx } = consumeRawArg(
        '--max-budget-pct',
        i,
        'a finite number in (0, 100]',
      );
      maxBudgetPct = parseMaxBudgetPct(value, '--max-budget-pct', true);
      sawMaxBudgetPct = true;
      i = nextIdx;
    } else if (arg.startsWith('--max-budget-pct=')) {
      if (sawMaxBudgetPct) {
        throw new Error('Duplicate --max-budget-pct option.');
      }
      maxBudgetPct = parseMaxBudgetPct(
        arg.slice('--max-budget-pct='.length),
        '--max-budget-pct',
        true,
      );
      sawMaxBudgetPct = true;
    } else if (arg === '--fail-on-budget') {
      failOnBudget = true;
    } else if (arg === '--smoke') {
      smoke = true;
    } else if (arg === '--skip-dev-parity') {
      skipDevParity = true;
    } else if (arg === '--out-dir') {
      if (sawOutDir) {
        throw new Error('Duplicate --out-dir option.');
      }
      const { resolved, nextIdx } = consumePathArg('--out-dir', i);
      outDir = resolved;
      sawOutDir = true;
      i = nextIdx;
    } else if (arg.startsWith('--out-dir=')) {
      if (sawOutDir) {
        throw new Error('Duplicate --out-dir option.');
      }
      outDir = validatePathValue(arg.slice('--out-dir='.length), '--out-dir');
      sawOutDir = true;
    } else if (arg === '--release-dir') {
      if (sawReleaseDir) {
        throw new Error('Duplicate --release-dir option.');
      }
      const nextRaw = validatedArgv[i + 1];
      if (
        nextRaw === undefined ||
        nextRaw.trim().length === 0 ||
        nextRaw.trimStart().startsWith('-') ||
        /[\x00-\x1f\x7f]/.test(nextRaw)
      ) {
        throw new Error('Option --release-dir requires a non-empty valid path.');
      }
      assertSafeWindowsDirSegments(nextRaw, nextRaw, '--release-dir');
      const resolvedReleaseDir = path.resolve(process.cwd(), nextRaw);
      assertSafeWindowsDirSegments(resolvedReleaseDir, nextRaw, '--release-dir');
      releaseDir = resolvedReleaseDir;
      sawReleaseDir = true;
      i += 1;
    } else if (arg.startsWith('--release-dir=')) {
      if (sawReleaseDir) {
        throw new Error('Duplicate --release-dir option.');
      }
      const rawVal = arg.slice('--release-dir='.length);
      if (rawVal.trim().length === 0 || rawVal.trimStart().startsWith('-') || /[\x00-\x1f\x7f]/.test(rawVal)) {
        throw new Error('Option --release-dir requires a non-empty valid path.');
      }
      assertSafeWindowsDirSegments(rawVal, rawVal, '--release-dir');
      const resolvedReleaseDir = path.resolve(process.cwd(), rawVal);
      assertSafeWindowsDirSegments(resolvedReleaseDir, rawVal, '--release-dir');
      releaseDir = resolvedReleaseDir;
      sawReleaseDir = true;
    } else if (arg === '--out') {
      if (sawOutFile) {
        throw new Error('Duplicate --out option.');
      }
      const nextRaw = validatedArgv[i + 1];
      if (
        nextRaw === undefined ||
        nextRaw.trim().length === 0 ||
        nextRaw.trimStart().startsWith('-') ||
        /[\x00-\x1f\x7f]/.test(nextRaw)
      ) {
        throw new Error('Option --out requires a non-empty valid path.');
      }
      assertRawArchiveOutNotDirPath(nextRaw);
      assertNoForbiddenWindowsPrefix(nextRaw, '--out');
      const resolvedOut = path.resolve(process.cwd(), nextRaw);
      assertValidArchiveFilename(path.basename(resolvedOut));
      assertSafeWindowsDirSegments(nextRaw, nextRaw, '--out');
      assertSafeWindowsDirSegments(resolvedOut, resolvedOut, '--out');
      outFile = resolvedOut;
      sawOutFile = true;
      i += 1;
    } else if (arg.startsWith('--out=')) {
      if (sawOutFile) {
        throw new Error('Duplicate --out option.');
      }
      const rawVal = arg.slice('--out='.length);
      if (rawVal.trim().length === 0 || rawVal.trimStart().startsWith('-') || /[\x00-\x1f\x7f]/.test(rawVal)) {
        throw new Error('Option --out requires a non-empty valid path.');
      }
      assertRawArchiveOutNotDirPath(rawVal);
      assertNoForbiddenWindowsPrefix(rawVal, '--out');
      const resolvedOut = path.resolve(process.cwd(), rawVal);
      assertValidArchiveFilename(path.basename(resolvedOut));
      assertSafeWindowsDirSegments(rawVal, rawVal, '--out');
      assertSafeWindowsDirSegments(resolvedOut, resolvedOut, '--out');
      outFile = resolvedOut;
      sawOutFile = true;
    } else if (arg === '--report-out') {
      if (sawReportOut) {
        throw new Error('Duplicate --report-out option.');
      }
      const nextRaw = validatedArgv[i + 1];
      if (
        nextRaw === undefined ||
        nextRaw.trim().length === 0 ||
        nextRaw.trimStart().startsWith('-') ||
        CONTROL_CHARS_RE.test(nextRaw)
      ) {
        throw new Error('Option --report-out requires a non-empty valid path.');
      }
      assertRawReportOutNotDirPath(nextRaw);
      assertNoForbiddenWindowsPrefix(nextRaw, '--report-out');
      const resolvedReport = path.resolve(process.cwd(), nextRaw);
      assertValidReportJsonFilename(path.basename(resolvedReport));
      assertSafeWindowsDirSegments(nextRaw, nextRaw, '--report-out');
      assertSafeWindowsDirSegments(resolvedReport, nextRaw, '--report-out');
      reportOut = resolvedReport;
      sawReportOut = true;
      i += 1;
    } else if (arg.startsWith('--report-out=')) {
      if (sawReportOut) {
        throw new Error('Duplicate --report-out option.');
      }
      const rawVal = arg.slice('--report-out='.length);
      if (
        rawVal.trim().length === 0 ||
        rawVal.trimStart().startsWith('-') ||
        CONTROL_CHARS_RE.test(rawVal)
      ) {
        throw new Error('Option --report-out requires a non-empty valid path.');
      }
      assertRawReportOutNotDirPath(rawVal);
      assertNoForbiddenWindowsPrefix(rawVal, '--report-out');
      const resolvedReport = path.resolve(process.cwd(), rawVal);
      assertValidReportJsonFilename(path.basename(resolvedReport));
      assertSafeWindowsDirSegments(rawVal, rawVal, '--report-out');
      assertSafeWindowsDirSegments(resolvedReport, rawVal, '--report-out');
      reportOut = resolvedReport;
      sawReportOut = true;
    } else if (arg === '--summary-out') {
      if (sawSummaryOut) {
        throw new Error('Duplicate --summary-out option.');
      }
      const nextRaw = validatedArgv[i + 1];
      if (
        nextRaw === undefined ||
        nextRaw.trim().length === 0 ||
        nextRaw.trimStart().startsWith('-') ||
        CONTROL_CHARS_RE.test(nextRaw)
      ) {
        throw new Error('Option --summary-out requires a non-empty valid path.');
      }
      assertRawSummaryOutNotDirPath(nextRaw);
      assertNoForbiddenWindowsPrefix(nextRaw, '--summary-out');
      const resolvedSummary = path.resolve(process.cwd(), nextRaw);
      assertValidSummaryMarkdownFilename(path.basename(resolvedSummary));
      assertSafeWindowsDirSegments(nextRaw, nextRaw, '--summary-out');
      assertSafeWindowsDirSegments(resolvedSummary, nextRaw, '--summary-out');
      summaryOut = resolvedSummary;
      sawSummaryOut = true;
      i += 1;
    } else if (arg.startsWith('--summary-out=')) {
      if (sawSummaryOut) {
        throw new Error('Duplicate --summary-out option.');
      }
      const rawVal = arg.slice('--summary-out='.length);
      if (
        rawVal.trim().length === 0 ||
        rawVal.trimStart().startsWith('-') ||
        CONTROL_CHARS_RE.test(rawVal)
      ) {
        throw new Error('Option --summary-out requires a non-empty valid path.');
      }
      assertRawSummaryOutNotDirPath(rawVal);
      assertNoForbiddenWindowsPrefix(rawVal, '--summary-out');
      const resolvedSummary = path.resolve(process.cwd(), rawVal);
      assertValidSummaryMarkdownFilename(path.basename(resolvedSummary));
      assertSafeWindowsDirSegments(rawVal, rawVal, '--summary-out');
      assertSafeWindowsDirSegments(resolvedSummary, rawVal, '--summary-out');
      summaryOut = resolvedSummary;
      sawSummaryOut = true;
    } else if (arg === '--verify-receipt') {
      if (sawVerifyReceipt) {
        throw new Error('Duplicate --verify-receipt option.');
      }
      verifyReceipt = true;
      sawVerifyReceipt = true;
    } else if (arg === '--bundle-out') {
      if (sawBundleOut) {
        throw new Error('Duplicate --bundle-out option.');
      }
      const { resolved, nextIdx } = consumePathArg('--bundle-out', i);
      bundleOut = resolved;
      sawBundleOut = true;
      i = nextIdx;
    } else if (arg.startsWith('--bundle-out=')) {
      if (sawBundleOut) {
        throw new Error('Duplicate --bundle-out option.');
      }
      bundleOut = validatePathValue(arg.slice('--bundle-out='.length), '--bundle-out');
      sawBundleOut = true;
    } else if (arg === '--bundle-force') {
      if (sawBundleForce) {
        throw new Error('Duplicate --bundle-force option.');
      }
      bundleForce = true;
      sawBundleForce = true;
    } else if (arg === '--test-workers') {
      if (sawTestWorkers) {
        throw new Error('Duplicate --test-workers option.');
      }
      const { value, nextIdx } = consumeRawArg('--test-workers', i, 'an integer value (1 or 2)');
      testWorkers = parseTestWorkersArg(value);
      sawTestWorkers = true;
      i = nextIdx;
    } else if (arg.startsWith('--test-workers=')) {
      if (sawTestWorkers) {
        throw new Error('Duplicate --test-workers option.');
      }
      testWorkers = parseTestWorkersArg(arg.slice('--test-workers='.length));
      sawTestWorkers = true;
    } else if (arg === '--diff-base') {
      if (sawDiffBase) {
        throw new Error('Duplicate --diff-base option.');
      }
      const { resolved, nextIdx } = consumePathArg('--diff-base', i);
      diffBase = resolved;
      sawDiffBase = true;
      i = nextIdx;
    } else if (arg.startsWith('--diff-base=')) {
      if (sawDiffBase) {
        throw new Error('Duplicate --diff-base option.');
      }
      diffBase = validatePathValue(arg.slice('--diff-base='.length), '--diff-base');
      sawDiffBase = true;
    } else if (arg === '--max-js-raw-delta-kb') {
      if (sawMaxJsRawDeltaKb) {
        throw new Error('Duplicate --max-js-raw-delta-kb option.');
      }
      const { value, nextIdx } = consumeRawArg('--max-js-raw-delta-kb', i, 'a finite number >= 0');
      maxJsRawDeltaKb = parseNonNegFiniteNumberArg(value, '--max-js-raw-delta-kb');
      sawMaxJsRawDeltaKb = true;
      i = nextIdx;
    } else if (arg.startsWith('--max-js-raw-delta-kb=')) {
      if (sawMaxJsRawDeltaKb) {
        throw new Error('Duplicate --max-js-raw-delta-kb option.');
      }
      maxJsRawDeltaKb = parseNonNegFiniteNumberArg(
        arg.slice('--max-js-raw-delta-kb='.length),
        '--max-js-raw-delta-kb',
      );
      sawMaxJsRawDeltaKb = true;
    } else if (arg === '--max-js-gzip-delta-kb') {
      if (sawMaxJsGzipDeltaKb) {
        throw new Error('Duplicate --max-js-gzip-delta-kb option.');
      }
      const { value, nextIdx } = consumeRawArg('--max-js-gzip-delta-kb', i, 'a finite number >= 0');
      maxJsGzipDeltaKb = parseNonNegFiniteNumberArg(value, '--max-js-gzip-delta-kb');
      sawMaxJsGzipDeltaKb = true;
      i = nextIdx;
    } else if (arg.startsWith('--max-js-gzip-delta-kb=')) {
      if (sawMaxJsGzipDeltaKb) {
        throw new Error('Duplicate --max-js-gzip-delta-kb option.');
      }
      maxJsGzipDeltaKb = parseNonNegFiniteNumberArg(
        arg.slice('--max-js-gzip-delta-kb='.length),
        '--max-js-gzip-delta-kb',
      );
      sawMaxJsGzipDeltaKb = true;
    } else if (arg === '--smoke-port') {
      if (sawSmokePort) {
        throw new Error('Duplicate --smoke-port option.');
      }
      const { value, nextIdx } = consumeRawArg('--smoke-port', i, 'an integer in [1024, 65535]');
      smokePort = parseStrictBoundedIntArg(value, '--smoke-port', 1024, 65535);
      sawSmokePort = true;
      i = nextIdx;
    } else if (arg.startsWith('--smoke-port=')) {
      if (sawSmokePort) {
        throw new Error('Duplicate --smoke-port option.');
      }
      smokePort = parseStrictBoundedIntArg(
        arg.slice('--smoke-port='.length),
        '--smoke-port',
        1024,
        65535,
      );
      sawSmokePort = true;
    } else if (arg === '--smoke-seed') {
      if (sawSmokeSeed) {
        throw new Error('Duplicate --smoke-seed option.');
      }
      const { value, nextIdx } = consumeRawArg('--smoke-seed', i, 'a non-negative safe integer');
      smokeSeed = parseStrictNonNegIntArg(value, '--smoke-seed');
      sawSmokeSeed = true;
      i = nextIdx;
    } else if (arg.startsWith('--smoke-seed=')) {
      if (sawSmokeSeed) {
        throw new Error('Duplicate --smoke-seed option.');
      }
      smokeSeed = parseStrictNonNegIntArg(arg.slice('--smoke-seed='.length), '--smoke-seed');
      sawSmokeSeed = true;
    } else if (arg === '--smoke-floors') {
      if (sawSmokeFloors) {
        throw new Error('Duplicate --smoke-floors option.');
      }
      const { value, nextIdx } = consumeRawArg('--smoke-floors', i, 'an integer in [1, 5]');
      smokeFloors = parseStrictBoundedIntArg(value, '--smoke-floors', 1, 5);
      sawSmokeFloors = true;
      i = nextIdx;
    } else if (arg.startsWith('--smoke-floors=')) {
      if (sawSmokeFloors) {
        throw new Error('Duplicate --smoke-floors option.');
      }
      smokeFloors = parseStrictBoundedIntArg(
        arg.slice('--smoke-floors='.length),
        '--smoke-floors',
        1,
        5,
      );
      sawSmokeFloors = true;
    } else if (arg === '--smoke-subpath') {
      if (sawSmokeSubpath) {
        throw new Error('Duplicate --smoke-subpath option.');
      }
      const { value, nextIdx } = consumeRawArg(
        '--smoke-subpath',
        i,
        'a subpath starting and ending with "/"',
      );
      if (!isValidSubpathPrefix(value)) {
        throw new Error(
          `Invalid --smoke-subpath="${value}" (must start and end with "/", contain at least one path segment, and contain no "..").`,
        );
      }
      smokeSubpath = value;
      sawSmokeSubpath = true;
      i = nextIdx;
    } else if (arg.startsWith('--smoke-subpath=')) {
      if (sawSmokeSubpath) {
        throw new Error('Duplicate --smoke-subpath option.');
      }
      const value = arg.slice('--smoke-subpath='.length);
      if (!isValidSubpathPrefix(value)) {
        throw new Error(
          `Invalid --smoke-subpath="${value}" (must start and end with "/", contain at least one path segment, and contain no "..").`,
        );
      }
      smokeSubpath = value;
      sawSmokeSubpath = true;
    } else if (arg === '--smoke-screenshots-dir') {
      if (sawSmokeScreenshotsDir) {
        throw new Error('Duplicate --smoke-screenshots-dir option.');
      }
      const { resolved, nextIdx } = consumePathArg('--smoke-screenshots-dir', i);
      smokeScreenshotsDir = resolved;
      sawSmokeScreenshotsDir = true;
      i = nextIdx;
    } else if (arg.startsWith('--smoke-screenshots-dir=')) {
      if (sawSmokeScreenshotsDir) {
        throw new Error('Duplicate --smoke-screenshots-dir option.');
      }
      smokeScreenshotsDir = validatePathValue(
        arg.slice('--smoke-screenshots-dir='.length),
        '--smoke-screenshots-dir',
      );
      sawSmokeScreenshotsDir = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (sawFast && sawFull) {
    throw new Error('Options --fast and --full are mutually exclusive.');
  }
  if (requireCleanGit && !doctor) {
    throw new Error('Option --require-clean-git requires --doctor.');
  }
  if (releaseDir !== null && outFile !== null) {
    throw new Error('Options --release-dir and --out are mutually exclusive.');
  }
  if (verifyReceipt && reportOut === null) {
    throw new Error('Option --verify-receipt requires --report-out <file.json>.');
  }
  if (bundleForce && bundleOut === null) {
    throw new Error('Option --bundle-force requires --bundle-out <dir>.');
  }
  if (diffBase === null) {
    if (failOnBudget) {
      throw new Error(
        'Option --fail-on-budget requires --diff-base <path> (note: preflight and pack always enforce release size budgets).',
      );
    }
    if (maxJsRawDeltaKb !== null) {
      throw new Error('Option --max-js-raw-delta-kb requires --diff-base <path>.');
    }
    if (maxJsGzipDeltaKb !== null) {
      throw new Error('Option --max-js-gzip-delta-kb requires --diff-base <path>.');
    }
  }
  if (!smoke) {
    if (sawSmokePort) {
      throw new Error('Option --smoke-port requires --smoke.');
    }
    if (sawSmokeSeed) {
      throw new Error('Option --smoke-seed requires --smoke.');
    }
    if (sawSmokeFloors) {
      throw new Error('Option --smoke-floors requires --smoke.');
    }
    if (sawSmokeSubpath) {
      throw new Error('Option --smoke-subpath requires --smoke.');
    }
    if (sawSmokeScreenshotsDir) {
      throw new Error('Option --smoke-screenshots-dir requires --smoke.');
    }
    if (skipDevParity) {
      throw new Error('Option --skip-dev-parity requires --smoke.');
    }
  }

  return {
    mode,
    doctor,
    requireCleanGit,
    maxBudgetPct,
    outDir,
    releaseDir: outFile === null ? (releaseDir ?? path.join(resolvedRepoRoot, '.vite', 'release')) : null,
    outFile,
    reportOut,
    summaryOut,
    verifyReceipt,
    bundleOut,
    bundleForce,
    testWorkers,
    diffBase,
    failOnBudget,
    maxJsRawDeltaKb,
    maxJsGzipDeltaKb,
    smoke,
    smokePort,
    smokeSeed,
    smokeFloors,
    smokeSubpath,
    smokeScreenshotsDir,
    skipDevParity,
    json,
    help,
  };
}

function formatSignedKb(kb: number): string {
  const fixed = formatFiniteFixedNoNegZero(kb, 2);
  if (fixed === 'n/a') {
    return 'n/a';
  }
  return kb > 0 && !/^0(?:\.0+)?$/.test(fixed) ? `+${fixed} kB` : `${fixed} kB`;
}

function deriveExpectedArchivePathFromJsonMeta(
  jsonPath: string,
  nameKey: string,
  versionKey: string,
  releaseDir: string,
): string | null {
  try {
    const readRes = readRegularFileSafeBounded({
      filePath: jsonPath,
      maxBytes: 4 * 1024 * 1024,
      minBytes: 1,
      label: `metadata "${jsonPath}"`,
    });
    if (!readRes.ok) {
      return null;
    }
    const parsed: unknown = JSON.parse(STRICT_UTF8_DECODER.decode(readRes.buffer));
    if (!isPlainObject(parsed)) {
      return null;
    }
    const pkgName = parsed[nameKey];
    const pkgVer = parsed[versionKey];
    if (typeof pkgName !== 'string' || typeof pkgVer !== 'string') {
      return null;
    }
    const safeName = sanitizePackageSegment(pkgName, nameKey);
    const safeVer = sanitizePackageSegment(pkgVer, versionKey);
    const filename = `${safeName}-${safeVer}.tar.gz`;
    assertValidArchiveFilename(filename);
    return path.join(releaseDir, filename);
  } catch {
    return null;
  }
}

function deriveExpectedArchivePathFromDistManifest(
  distDir: string,
  releaseDir: string,
): string | null {
  return deriveExpectedArchivePathFromJsonMeta(
    path.join(distDir, BUILD_MANIFEST_FILENAME),
    'packageName',
    'packageVersion',
    releaseDir,
  );
}

function deriveExpectedArchivePathFromPackageJson(
  repoRoot: string,
  releaseDir: string,
): string | null {
  return deriveExpectedArchivePathFromJsonMeta(
    path.join(repoRoot, 'package.json'),
    'name',
    'version',
    releaseDir,
  );
}

export async function runReleaseCut(
  options: RunReleaseCutOptions | CutCliOptions = {},
  repoRoot: string = REPO_ROOT,
  signal?: AbortSignal,
): Promise<ReleaseCutReport> {
  const wallStart = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid cut options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const validatedSignal = assertOptionalAbortSignal(signal);
  const resolvedRepoRoot = resolveSafeCutRepoRoot(repoRoot);
  let runners: ReleaseCutRunners = {};
  const rawRunnersOpt: unknown = safeReadProp(rawOptions, 'runners', 'cut options.runners');
  if (rawRunnersOpt !== undefined) {
    if (!isPlainObject(rawRunnersOpt)) {
      throw new Error(
        `Invalid runners option "${formatUntrustedValue(rawRunnersOpt)}" (expected plain object).`,
      );
    }
    const runDoctor = safeReadProp(rawRunnersOpt, 'runDoctor', 'cut options.runners.runDoctor') as
      | ReleaseCutRunners['runDoctor']
      | undefined;
    const runPreflight = safeReadProp(
      rawRunnersOpt,
      'runPreflight',
      'cut options.runners.runPreflight',
    ) as ReleaseCutRunners['runPreflight'] | undefined;
    const packArchive = safeReadProp(
      rawRunnersOpt,
      'packArchive',
      'cut options.runners.packArchive',
    ) as ReleaseCutRunners['packArchive'] | undefined;
    const verifyArchive = safeReadProp(
      rawRunnersOpt,
      'verifyArchive',
      'cut options.runners.verifyArchive',
    ) as ReleaseCutRunners['verifyArchive'] | undefined;
    const runDiff = safeReadProp(rawRunnersOpt, 'runDiff', 'cut options.runners.runDiff') as
      | ReleaseCutRunners['runDiff']
      | undefined;
    const runSmoke = safeReadProp(rawRunnersOpt, 'runSmoke', 'cut options.runners.runSmoke') as
      | ReleaseCutRunners['runSmoke']
      | undefined;
    const verifyReceiptRunner = safeReadProp(
      rawRunnersOpt,
      'verifyReceipt',
      'cut options.runners.verifyReceipt',
    ) as ReleaseCutRunners['verifyReceipt'] | undefined;
    const bundleArtifacts = safeReadProp(
      rawRunnersOpt,
      'bundleArtifacts',
      'cut options.runners.bundleArtifacts',
    ) as ReleaseCutRunners['bundleArtifacts'] | undefined;
    runners = {
      ...(runDoctor !== undefined ? { runDoctor } : {}),
      ...(runPreflight !== undefined ? { runPreflight } : {}),
      ...(packArchive !== undefined ? { packArchive } : {}),
      ...(verifyArchive !== undefined ? { verifyArchive } : {}),
      ...(runDiff !== undefined ? { runDiff } : {}),
      ...(runSmoke !== undefined ? { runSmoke } : {}),
      ...(verifyReceiptRunner !== undefined ? { verifyReceipt: verifyReceiptRunner } : {}),
      ...(bundleArtifacts !== undefined ? { bundleArtifacts } : {}),
    };
  }

  const rawModeInput: unknown = safeReadProp(rawOptions, 'mode', 'cut options.mode');
  const mode = rawModeInput !== undefined ? rawModeInput : 'full';
  if (mode !== 'fast' && mode !== 'full') {
    throw new Error(`Invalid cut mode "${formatUntrustedValue(mode)}" (expected "fast" or "full").`);
  }

  const rawDoctorInput: unknown = safeReadProp(rawOptions, 'doctor', 'cut options.doctor');
  const rawDoctor: unknown = rawDoctorInput !== undefined ? rawDoctorInput : false;
  if (typeof rawDoctor !== 'boolean') {
    throw new Error(
      `Invalid doctor "${formatUntrustedValue(rawDoctor)}" (expected boolean).`,
    );
  }
  const doctor = rawDoctor;

  const rawRequireCleanGitInput: unknown = safeReadProp(
    rawOptions,
    'requireCleanGit',
    'cut options.requireCleanGit',
  );
  const rawRequireCleanGit: unknown =
    rawRequireCleanGitInput !== undefined ? rawRequireCleanGitInput : false;
  if (typeof rawRequireCleanGit !== 'boolean') {
    throw new Error(
      `Invalid requireCleanGit "${formatUntrustedValue(rawRequireCleanGit)}" (expected boolean).`,
    );
  }
  const requireCleanGit = rawRequireCleanGit;
  if (requireCleanGit && !doctor) {
    throw new Error('Option --require-clean-git requires --doctor.');
  }

  const rawMaxBudgetPctInput: unknown = safeReadProp(
    rawOptions,
    'maxBudgetPct',
    'cut options.maxBudgetPct',
  );
  const maxBudgetPct =
    rawMaxBudgetPctInput !== undefined && rawMaxBudgetPctInput !== null
      ? parseMaxBudgetPct(rawMaxBudgetPctInput, '--max-budget-pct', false)
      : null;

  const rawTestWorkersInput: unknown = safeReadProp(
    rawOptions,
    'testWorkers',
    'cut options.testWorkers',
  );
  const testWorkers = rawTestWorkersInput !== undefined ? rawTestWorkersInput : 2;
  if (testWorkers !== 1 && testWorkers !== 2) {
    throw new Error(`Invalid testWorkers "${formatUntrustedValue(testWorkers)}" (expected 1 or 2).`);
  }

  const rawOutDir: unknown = safeReadProp(rawOptions, 'outDir', 'cut options.outDir');
  if (
    rawOutDir !== undefined &&
    (typeof rawOutDir !== 'string' ||
      rawOutDir.trim().length === 0 ||
      /[\x00-\x1f\x7f]/.test(rawOutDir))
  ) {
    throw new Error('Option --out-dir requires a non-empty valid path.');
  }
  if (rawOutDir !== undefined) {
    assertSafeWindowsDirSegments(rawOutDir, rawOutDir, '--out-dir');
  }
  const requestedOutDir =
    rawOutDir !== undefined
      ? path.resolve(resolvedRepoRoot, rawOutDir)
      : path.join(resolvedRepoRoot, 'dist');
  assertSafeWindowsDirSegments(requestedOutDir, requestedOutDir, '--out-dir');
  const safeOutDir = assertSafeOutDir(requestedOutDir, resolvedRepoRoot);
  const canonicalOutDir = resolveCanonicalThroughExistingAncestor(safeOutDir);

  const rawReleaseDirVal: unknown = safeReadProp(
    rawOptions,
    'releaseDir',
    'cut options.releaseDir',
  );
  const rawReleaseDir = rawReleaseDirVal !== undefined ? rawReleaseDirVal : null;
  const rawOutFileVal: unknown = safeReadProp(rawOptions, 'outFile', 'cut options.outFile');
  const rawOutFile = rawOutFileVal !== undefined ? rawOutFileVal : null;
  if (rawReleaseDir !== null && rawOutFile !== null) {
    throw new Error('Options --release-dir and --out are mutually exclusive.');
  }

  let effectiveReleaseDir: string | null = null;
  let canonicalReleaseDir: string | null = null;
  let effectiveOutFile: string | null = null;
  let canonicalOutFile: string | null = null;
  let canonicalOutSha: string | null = null;
  let predictedDefaultArchive: string | null = null;
  let canonicalPredictedArchive: string | null = null;
  let canonicalPredictedSha: string | null = null;

  if (rawOutFile !== null) {
    if (
      typeof rawOutFile !== 'string' ||
      rawOutFile.trim().length === 0 ||
      /[\x00-\x1f\x7f]/.test(rawOutFile)
    ) {
      throw new Error('Option --out requires a non-empty valid path.');
    }
    assertRawArchiveOutNotDirPath(rawOutFile);
    const resolvedOutFile = path.resolve(resolvedRepoRoot, rawOutFile);
    const outBasename = path.basename(resolvedOutFile);
    if (!/^[/\\]{2}/.test(rawOutFile) && !/^[A-Za-z]:(?![/\\])/.test(rawOutFile)) {
      assertValidArchiveFilename(outBasename);
    }
    assertSafeWindowsDirSegments(rawOutFile, rawOutFile, '--out');
    assertSafeWindowsDirSegments(resolvedOutFile, resolvedOutFile, '--out');
    assertValidArchiveFilename(outBasename);
    const safeOutParent = assertSafeOutDir(path.dirname(resolvedOutFile), resolvedRepoRoot);
    const canonicalOutParent = resolveCanonicalThroughExistingAncestor(safeOutParent);
    if (isSameOrSubpath(canonicalOutDir, canonicalOutParent)) {
      throw new Error(`Refusing to write release archive inside --out-dir "${safeOutDir}".`);
    }
    const candidateOutFile = path.join(safeOutParent, outBasename);
    assertSafeArchiveTargetFile(candidateOutFile, 'archive output --out');
    assertSafeArchiveTargetFile(`${candidateOutFile}.sha256`, 'archive checksum sidecar');
    canonicalOutFile = resolveCanonicalThroughExistingAncestor(candidateOutFile);
    canonicalOutSha = resolveCanonicalThroughExistingAncestor(`${candidateOutFile}.sha256`);
    if (
      pathsOverlap(canonicalOutDir, canonicalOutFile) ||
      pathsOverlap(canonicalOutDir, canonicalOutSha)
    ) {
      throw new Error(
        `Refusing archive output --out "${candidateOutFile}" overlapping --out-dir "${safeOutDir}".`,
      );
    }
    effectiveOutFile = candidateOutFile;
  } else {
    if (
      rawReleaseDir !== null &&
      (typeof rawReleaseDir !== 'string' ||
        rawReleaseDir.trim().length === 0 ||
        /[\x00-\x1f\x7f]/.test(rawReleaseDir))
    ) {
      throw new Error('Option --release-dir requires a non-empty valid path.');
    }
    if (rawReleaseDir !== null) {
      assertSafeWindowsDirSegments(rawReleaseDir, rawReleaseDir, '--release-dir');
    }
    const targetReleaseDir =
      rawReleaseDir !== null
        ? path.resolve(resolvedRepoRoot, rawReleaseDir)
        : path.join(resolvedRepoRoot, '.vite', 'release');
    assertSafeWindowsDirSegments(targetReleaseDir, targetReleaseDir, '--release-dir');
    const safeReleaseDir = assertSafeOutDir(targetReleaseDir, resolvedRepoRoot);
    canonicalReleaseDir = resolveCanonicalThroughExistingAncestor(safeReleaseDir);
    if (isSameOrSubpath(canonicalOutDir, canonicalReleaseDir)) {
      throw new Error(`Refusing to write release archive inside --out-dir "${safeOutDir}".`);
    }
    effectiveReleaseDir = safeReleaseDir;
    predictedDefaultArchive = deriveExpectedArchivePathFromPackageJson(
      resolvedRepoRoot,
      effectiveReleaseDir,
    );
    if (predictedDefaultArchive !== null) {
      assertSafeArchiveTargetFile(predictedDefaultArchive, 'expected archive output');
      assertSafeArchiveTargetFile(
        `${predictedDefaultArchive}.sha256`,
        'expected archive checksum sidecar',
      );
      canonicalPredictedArchive = resolveCanonicalThroughExistingAncestor(predictedDefaultArchive);
      canonicalPredictedSha = resolveCanonicalThroughExistingAncestor(
        `${predictedDefaultArchive}.sha256`,
      );
      if (
        pathsOverlap(canonicalOutDir, canonicalPredictedArchive) ||
        pathsOverlap(canonicalOutDir, canonicalPredictedSha)
      ) {
        throw new Error(
          `Refusing expected archive output "${predictedDefaultArchive}" overlapping --out-dir "${safeOutDir}".`,
        );
      }
    }
  }

  const rawDiffBaseVal: unknown = safeReadProp(rawOptions, 'diffBase', 'cut options.diffBase');
  const rawDiffBase = rawDiffBaseVal !== undefined ? rawDiffBaseVal : null;
  const rawFailOnBudgetInput: unknown = safeReadProp(
    rawOptions,
    'failOnBudget',
    'cut options.failOnBudget',
  );
  const rawFailOnBudget: unknown =
    rawFailOnBudgetInput !== undefined ? rawFailOnBudgetInput : false;
  if (typeof rawFailOnBudget !== 'boolean') {
    throw new Error(
      `Invalid --fail-on-budget="${formatUntrustedValue(rawFailOnBudget)}" (expected boolean).`,
    );
  }
  const failOnBudget = rawFailOnBudget;
  const rawMaxJsRawDeltaKbVal: unknown = safeReadProp(
    rawOptions,
    'maxJsRawDeltaKb',
    'cut options.maxJsRawDeltaKb',
  );
  const rawMaxJsRawDeltaKb = rawMaxJsRawDeltaKbVal !== undefined ? rawMaxJsRawDeltaKbVal : null;
  const rawMaxJsGzipDeltaKbVal: unknown = safeReadProp(
    rawOptions,
    'maxJsGzipDeltaKb',
    'cut options.maxJsGzipDeltaKb',
  );
  const rawMaxJsGzipDeltaKb = rawMaxJsGzipDeltaKbVal !== undefined ? rawMaxJsGzipDeltaKbVal : null;

  let maxJsRawDeltaKb: number | null = null;
  if (rawMaxJsRawDeltaKb !== null) {
    if (typeof rawMaxJsRawDeltaKb !== 'number' || !Number.isFinite(rawMaxJsRawDeltaKb) || rawMaxJsRawDeltaKb < 0) {
      throw new Error(
        `Invalid --max-js-raw-delta-kb="${formatUntrustedValue(rawMaxJsRawDeltaKb)}" (expected finite number >= 0).`,
      );
    }
    maxJsRawDeltaKb = normalizeZero(rawMaxJsRawDeltaKb);
  }

  let maxJsGzipDeltaKb: number | null = null;
  if (rawMaxJsGzipDeltaKb !== null) {
    if (
      typeof rawMaxJsGzipDeltaKb !== 'number' ||
      !Number.isFinite(rawMaxJsGzipDeltaKb) ||
      rawMaxJsGzipDeltaKb < 0
    ) {
      throw new Error(
        `Invalid --max-js-gzip-delta-kb="${formatUntrustedValue(rawMaxJsGzipDeltaKb)}" (expected finite number >= 0).`,
      );
    }
    maxJsGzipDeltaKb = normalizeZero(rawMaxJsGzipDeltaKb);
  }

  let resolvedDiffBase: string | null = null;
  let canonicalDiffBase: string | null = null;
  if (rawDiffBase === null) {
    if (failOnBudget) {
      throw new Error(
        'Option --fail-on-budget requires --diff-base <path> (note: preflight and pack always enforce release size budgets).',
      );
    }
    if (maxJsRawDeltaKb !== null) {
      throw new Error('Option --max-js-raw-delta-kb requires --diff-base <path>.');
    }
    if (maxJsGzipDeltaKb !== null) {
      throw new Error('Option --max-js-gzip-delta-kb requires --diff-base <path>.');
    }
  } else {
    if (
      typeof rawDiffBase !== 'string' ||
      rawDiffBase.trim().length === 0 ||
      /[\x00-\x1f\x7f]/.test(rawDiffBase)
    ) {
      throw new Error('Option --diff-base requires a non-empty valid path.');
    }
    assertSafeWindowsDirSegments(rawDiffBase, rawDiffBase, '--diff-base');
    resolvedDiffBase = path.resolve(resolvedRepoRoot, rawDiffBase);
    assertSafeWindowsDirSegments(resolvedDiffBase, resolvedDiffBase, '--diff-base');
    const diffBaseAncestor = findForbiddenSymlinkAncestor(resolvedDiffBase);
    if (diffBaseAncestor.kind === 'symlink') {
      throw new Error(
        `Release diff baseline "${resolvedDiffBase}" traverses forbidden symbolic link/junction ancestor "${diffBaseAncestor.ancestor}".`,
      );
    }
    if (diffBaseAncestor.kind === 'error') {
      throw new Error(
        `Release diff baseline "${resolvedDiffBase}" failed ancestor inspection at "${diffBaseAncestor.ancestor}": ${diffBaseAncestor.message}`,
      );
    }
    canonicalDiffBase = resolveCanonicalThroughExistingAncestor(resolvedDiffBase);
    assertSafeWindowsDirSegments(canonicalDiffBase, resolvedDiffBase, '--diff-base');
    if (isSameOrSubpath(canonicalOutDir, canonicalDiffBase)) {
      throw new Error(
        `Refusing --diff-base "${resolvedDiffBase}" inside build --out-dir "${safeOutDir}" (preflight cleans --out-dir before diff runs).`,
      );
    }
    if (isSameOrSubpath(canonicalDiffBase, canonicalOutDir)) {
      throw new Error(
        `Refusing --diff-base "${resolvedDiffBase}" because it overlaps build --out-dir "${safeOutDir}" (preflight cleans and writes --out-dir before diff runs).`,
      );
    }
    if (effectiveOutFile !== null && canonicalOutFile !== null && canonicalOutSha !== null) {
      if (
        pathsOverlap(canonicalDiffBase, canonicalOutFile) ||
        pathsOverlap(canonicalDiffBase, canonicalOutSha)
      ) {
        throw new Error(
          `Refusing --diff-base "${resolvedDiffBase}" because it collides with archive output --out "${effectiveOutFile}".`,
        );
      }
    } else if (effectiveReleaseDir !== null && canonicalReleaseDir !== null) {
      if (isSameOrSubpath(canonicalDiffBase, canonicalReleaseDir)) {
        throw new Error(
          `Refusing --diff-base "${resolvedDiffBase}" because archive output --release-dir "${effectiveReleaseDir}" is inside or equal to the diff baseline.`,
        );
      }
      if (
        predictedDefaultArchive !== null &&
        canonicalPredictedArchive !== null &&
        canonicalPredictedSha !== null
      ) {
        if (
          pathsOverlap(canonicalDiffBase, canonicalPredictedArchive) ||
          pathsOverlap(canonicalDiffBase, canonicalPredictedSha)
        ) {
          throw new Error(
            `Refusing --diff-base "${resolvedDiffBase}" because it collides with expected archive output "${predictedDefaultArchive}". Specify a different --out or --release-dir, or copy the baseline archive first.`,
          );
        }
      }
    }
    if (runners.runDiff === undefined) {
      let baseStat: fs.Stats;
      try {
        baseStat = fs.lstatSync(resolvedDiffBase);
      } catch (err: unknown) {
        const msg = formatUnknownError(err);
        throw new Error(`Release diff baseline "${resolvedDiffBase}" cannot be inspected: ${msg}`);
      }
      if (baseStat.isSymbolicLink()) {
        throw new Error(`Release diff baseline "${resolvedDiffBase}" must not be a symbolic link.`);
      }
      if (!baseStat.isFile() && !baseStat.isDirectory()) {
        throw new Error(
          `Release diff baseline "${resolvedDiffBase}" must be a regular file or directory.`,
        );
      }
    }
  }

  const rawSmokeInput: unknown = safeReadProp(rawOptions, 'smoke', 'cut options.smoke');
  const rawSmoke: unknown = rawSmokeInput !== undefined ? rawSmokeInput : false;
  if (typeof rawSmoke !== 'boolean') {
    throw new Error(
      `Invalid --smoke="${formatUntrustedValue(rawSmoke)}" (expected boolean).`,
    );
  }
  const smoke = rawSmoke;
  const rawSmokePortInput: unknown = safeReadProp(rawOptions, 'smokePort', 'cut options.smokePort');
  const smokePort = rawSmokePortInput !== undefined ? rawSmokePortInput : DEFAULT_CUT_SMOKE_PORT;
  const rawSmokeSeedInput: unknown = safeReadProp(rawOptions, 'smokeSeed', 'cut options.smokeSeed');
  const smokeSeed = rawSmokeSeedInput !== undefined ? rawSmokeSeedInput : DEFAULT_CUT_SMOKE_SEED;
  const rawSmokeFloorsInput: unknown = safeReadProp(
    rawOptions,
    'smokeFloors',
    'cut options.smokeFloors',
  );
  const smokeFloors =
    rawSmokeFloorsInput !== undefined ? rawSmokeFloorsInput : DEFAULT_CUT_SMOKE_FLOORS;
  const rawSmokeSubpathInput: unknown = safeReadProp(
    rawOptions,
    'smokeSubpath',
    'cut options.smokeSubpath',
  );
  const smokeSubpath =
    rawSmokeSubpathInput !== undefined ? rawSmokeSubpathInput : DEFAULT_CUT_SMOKE_SUBPATH;
  const rawSmokeScreenshotsDirVal: unknown = safeReadProp(
    rawOptions,
    'smokeScreenshotsDir',
    'cut options.smokeScreenshotsDir',
  );
  const rawSmokeScreenshotsDir =
    rawSmokeScreenshotsDirVal !== undefined ? rawSmokeScreenshotsDirVal : null;
  const rawSkipDevParityInput: unknown = safeReadProp(
    rawOptions,
    'skipDevParity',
    'cut options.skipDevParity',
  );
  const rawSkipDevParity: unknown =
    rawSkipDevParityInput !== undefined ? rawSkipDevParityInput : false;
  if (typeof rawSkipDevParity !== 'boolean') {
    throw new Error(
      `Invalid --skip-dev-parity="${formatUntrustedValue(rawSkipDevParity)}" (expected boolean).`,
    );
  }
  const skipDevParity = rawSkipDevParity;

  if (
    typeof smokePort !== 'number' ||
    !Number.isSafeInteger(smokePort) ||
    smokePort < 1024 ||
    smokePort > 65535
  ) {
    throw new Error(`Invalid --smoke-port="${formatUntrustedValue(smokePort)}" (expected integer in [1024, 65535]).`);
  }
  if (typeof smokeSeed !== 'number' || !Number.isSafeInteger(smokeSeed) || smokeSeed < 0) {
    throw new Error(`Invalid --smoke-seed="${formatUntrustedValue(smokeSeed)}" (expected non-negative safe integer).`);
  }
  if (
    typeof smokeFloors !== 'number' ||
    !Number.isSafeInteger(smokeFloors) ||
    smokeFloors < 1 ||
    smokeFloors > 5
  ) {
    throw new Error(`Invalid --smoke-floors="${formatUntrustedValue(smokeFloors)}" (expected integer in [1, 5]).`);
  }
  if (typeof smokeSubpath !== 'string' || !isValidSubpathPrefix(smokeSubpath)) {
    throw new Error(
      `Invalid --smoke-subpath="${formatUntrustedValue(smokeSubpath)}" (must start and end with "/", contain at least one path segment, and contain no "..").`,
    );
  }
  if (!smoke && rawSmokeScreenshotsDir !== null) {
    throw new Error('Option --smoke-screenshots-dir requires --smoke.');
  }
  if (!smoke && skipDevParity) {
    throw new Error('Option --skip-dev-parity requires --smoke.');
  }

  let effectiveSmokeScreenshotsDir: string | null = null;
  let canonicalSmokeScreenshotsDir: string | null = null;
  if (rawSmokeScreenshotsDir !== null) {
    canonicalSmokeScreenshotsDir = assertSafeSmokeScreenshotsDir(
      rawSmokeScreenshotsDir as string,
      resolvedRepoRoot,
    );
    effectiveSmokeScreenshotsDir = canonicalSmokeScreenshotsDir;
    if (pathsOverlap(canonicalOutDir, canonicalSmokeScreenshotsDir)) {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}" overlapping build --out-dir "${safeOutDir}".`,
      );
    }
    if (effectiveOutFile !== null && canonicalOutFile !== null && canonicalOutSha !== null) {
      if (
        pathsOverlap(canonicalOutFile, canonicalSmokeScreenshotsDir) ||
        pathsOverlap(canonicalOutSha, canonicalSmokeScreenshotsDir)
      ) {
        throw new Error(
          `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}" overlapping archive output --out "${effectiveOutFile}".`,
        );
      }
    } else if (effectiveReleaseDir !== null && canonicalReleaseDir !== null) {
      if (isSameOrSubpath(canonicalSmokeScreenshotsDir, canonicalReleaseDir)) {
        throw new Error(
          `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}" overlapping archive output --release-dir "${effectiveReleaseDir}".`,
        );
      }
      if (
        predictedDefaultArchive !== null &&
        canonicalPredictedArchive !== null &&
        canonicalPredictedSha !== null &&
        (pathsOverlap(canonicalPredictedArchive, canonicalSmokeScreenshotsDir) ||
          pathsOverlap(canonicalPredictedSha, canonicalSmokeScreenshotsDir))
      ) {
        throw new Error(
          `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}" overlapping expected archive output "${predictedDefaultArchive}".`,
        );
      }
    }
    if (
      resolvedDiffBase !== null &&
      canonicalDiffBase !== null &&
      pathsOverlap(canonicalDiffBase, canonicalSmokeScreenshotsDir)
    ) {
      throw new Error(
        `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}" overlapping --diff-base "${resolvedDiffBase}".`,
      );
    }
  }

  const rawVerifyReceiptInput: unknown = safeReadProp(
    rawOptions,
    'verifyReceipt',
    'cut options.verifyReceipt',
  );
  const rawVerifyReceipt: unknown =
    rawVerifyReceiptInput !== undefined ? rawVerifyReceiptInput : false;
  if (typeof rawVerifyReceipt !== 'boolean') {
    throw new Error(
      `Invalid --verify-receipt="${formatUntrustedValue(rawVerifyReceipt)}" (expected boolean).`,
    );
  }
  const verifyReceipt = rawVerifyReceipt;
  const rawReportOutVal: unknown = safeReadProp(rawOptions, 'reportOut', 'cut options.reportOut');
  const rawReportOut = rawReportOutVal !== undefined ? rawReportOutVal : null;
  if (verifyReceipt && rawReportOut === null) {
    throw new Error('Option --verify-receipt requires --report-out <file.json>.');
  }
  let effectiveReportOut: string | null = null;
  let canonicalReportOut: string | null = null;
  if (rawReportOut !== null) {
    if (
      typeof rawReportOut !== 'string' ||
      rawReportOut.trim().length === 0 ||
      rawReportOut.includes('\0')
    ) {
      throw new Error('Option --report-out requires a non-empty valid path.');
    }
    assertRawReportOutNotDirPath(rawReportOut);
    const resolvedReportOut = path.resolve(resolvedRepoRoot, rawReportOut);
    const reportBasename = path.basename(resolvedReportOut);
    assertValidReportJsonFilename(reportBasename);
    if (/[\x00-\x1f\x7f]/.test(rawReportOut) || /[\x00-\x1f\x7f]/.test(resolvedReportOut)) {
      throw new Error('Option --report-out requires a non-empty valid path.');
    }
    assertSafeWindowsDirSegments(rawReportOut, rawReportOut, '--report-out');
    assertSafeWindowsDirSegments(resolvedReportOut, resolvedReportOut, '--report-out');
    const safeReportParent = assertSafeOutDir(path.dirname(resolvedReportOut), resolvedRepoRoot);
    const candidateReportOut = path.join(safeReportParent, reportBasename);
    assertSafeArchiveTargetFile(candidateReportOut, 'release report --report-out');
    canonicalReportOut = resolveCanonicalThroughExistingAncestor(candidateReportOut);
    assertSafeWindowsDirSegments(canonicalReportOut, resolvedReportOut, '--report-out');
    assertSafeArchiveTargetFile(canonicalReportOut, 'release report --report-out');

    if (pathsOverlap(canonicalOutDir, canonicalReportOut)) {
      throw new Error(
        `Refusing release report --report-out "${candidateReportOut}" overlapping build --out-dir "${safeOutDir}".`,
      );
    }
    if (effectiveOutFile !== null && canonicalOutFile !== null && canonicalOutSha !== null) {
      if (
        pathsOverlap(canonicalOutFile, canonicalReportOut) ||
        pathsOverlap(canonicalOutSha, canonicalReportOut)
      ) {
        throw new Error(
          `Refusing release report --report-out "${candidateReportOut}" overlapping archive output --out "${effectiveOutFile}".`,
        );
      }
    } else if (effectiveReleaseDir !== null && canonicalReleaseDir !== null) {
      if (isSameOrSubpath(canonicalReportOut, canonicalReleaseDir)) {
        throw new Error(
          `Refusing release report --report-out "${candidateReportOut}" overlapping archive output --release-dir "${effectiveReleaseDir}".`,
        );
      }
      if (
        predictedDefaultArchive !== null &&
        canonicalPredictedArchive !== null &&
        canonicalPredictedSha !== null &&
        (pathsOverlap(canonicalPredictedArchive, canonicalReportOut) ||
          pathsOverlap(canonicalPredictedSha, canonicalReportOut))
      ) {
        throw new Error(
          `Refusing release report --report-out "${candidateReportOut}" overlapping expected archive output "${predictedDefaultArchive}".`,
        );
      }
    }
    if (
      resolvedDiffBase !== null &&
      canonicalDiffBase !== null &&
      pathsOverlap(canonicalDiffBase, canonicalReportOut)
    ) {
      throw new Error(
        `Refusing release report --report-out "${candidateReportOut}" overlapping --diff-base "${resolvedDiffBase}".`,
      );
    }
    if (
      effectiveSmokeScreenshotsDir !== null &&
      canonicalSmokeScreenshotsDir !== null &&
      pathsOverlap(canonicalSmokeScreenshotsDir, canonicalReportOut)
    ) {
      throw new Error(
        `Refusing release report --report-out "${candidateReportOut}" overlapping --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}".`,
      );
    }
    effectiveReportOut = canonicalReportOut;
  }

  const rawBundleOutInput: unknown = safeReadProp(rawOptions, 'bundleOut', 'cut options.bundleOut');
  const rawBundleOut: unknown = rawBundleOutInput !== undefined ? rawBundleOutInput : null;
  const rawBundleForceInput: unknown = safeReadProp(
    rawOptions,
    'bundleForce',
    'cut options.bundleForce',
  );
  const rawBundleForce: unknown = rawBundleForceInput !== undefined ? rawBundleForceInput : false;
  if (typeof rawBundleForce !== 'boolean') {
    throw new Error(
      `Invalid --bundle-force="${formatUntrustedValue(rawBundleForce)}" (expected boolean).`,
    );
  }
  const bundleForce = rawBundleForce;
  if (bundleForce && rawBundleOut === null) {
    throw new Error('Option --bundle-force requires --bundle-out <dir>.');
  }

  let resolvedBundleOut: string | null = null;
  let effectiveBundleOut: string | null = null;
  let canonicalBundleOut: string | null = null;
  if (rawBundleOut !== null) {
    if (
      typeof rawBundleOut !== 'string' ||
      rawBundleOut.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawBundleOut)
    ) {
      throw new Error('Option --bundle-out requires a non-empty valid path.');
    }
    assertSafeWindowsDirSegments(rawBundleOut, rawBundleOut, '--bundle-out');
    resolvedBundleOut = path.resolve(resolvedRepoRoot, rawBundleOut);
    assertSafeWindowsDirSegments(resolvedBundleOut, resolvedBundleOut, '--bundle-out');
    assertNoForbiddenSymlinkAncestorForBundleOut(resolvedBundleOut, resolvedRepoRoot);
    canonicalBundleOut = assertSafeOutDir(resolvedBundleOut, resolvedRepoRoot);
    assertSafeWindowsDirSegments(canonicalBundleOut, resolvedBundleOut, '--bundle-out');

    let existingBundleStat: fs.Stats | null = null;
    try {
      existingBundleStat = fs.lstatSync(canonicalBundleOut);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw new Error(
          `Refusing --bundle-out "${canonicalBundleOut}": cannot inspect target (${formatUnknownError(err)}).`,
        );
      }
    }
    if (existingBundleStat !== null) {
      if (existingBundleStat.isSymbolicLink()) {
        throw new Error(
          `Refusing --bundle-out "${canonicalBundleOut}": target must not be a symbolic link.`,
        );
      }
      if (!existingBundleStat.isDirectory()) {
        throw new Error(
          `Refusing --bundle-out "${canonicalBundleOut}": existing target is not a directory.`,
        );
      }
    }

    const bundleCandidates = [resolvedBundleOut, canonicalBundleOut];
    if (anyPathsOverlap(bundleCandidates, [safeOutDir, canonicalOutDir])) {
      throw new Error(
        `Refusing --bundle-out "${canonicalBundleOut}" overlapping build --out-dir "${safeOutDir}".`,
      );
    }
    if (effectiveOutFile !== null && canonicalOutFile !== null && canonicalOutSha !== null) {
      if (anyPathsOverlap(bundleCandidates, [effectiveOutFile, canonicalOutFile, canonicalOutSha])) {
        throw new Error(
          `Refusing --bundle-out "${canonicalBundleOut}" overlapping archive output --out "${effectiveOutFile}".`,
        );
      }
    } else if (effectiveReleaseDir !== null && canonicalReleaseDir !== null) {
      if (anyPathsOverlap(bundleCandidates, [effectiveReleaseDir, canonicalReleaseDir])) {
        throw new Error(
          `Refusing --bundle-out "${canonicalBundleOut}" overlapping archive output --release-dir "${effectiveReleaseDir}".`,
        );
      }
      if (
        predictedDefaultArchive !== null &&
        canonicalPredictedArchive !== null &&
        canonicalPredictedSha !== null &&
        anyPathsOverlap(bundleCandidates, [canonicalPredictedArchive, canonicalPredictedSha])
      ) {
        throw new Error(
          `Refusing --bundle-out "${canonicalBundleOut}" overlapping expected archive output "${predictedDefaultArchive}".`,
        );
      }
    }
    if (
      resolvedDiffBase !== null &&
      canonicalDiffBase !== null &&
      anyPathsOverlap(bundleCandidates, [resolvedDiffBase, canonicalDiffBase])
    ) {
      throw new Error(
        `Refusing --bundle-out "${canonicalBundleOut}" overlapping --diff-base "${resolvedDiffBase}".`,
      );
    }
    if (
      effectiveSmokeScreenshotsDir !== null &&
      canonicalSmokeScreenshotsDir !== null &&
      anyPathsOverlap(bundleCandidates, [effectiveSmokeScreenshotsDir, canonicalSmokeScreenshotsDir])
    ) {
      throw new Error(
        `Refusing --bundle-out "${canonicalBundleOut}" overlapping --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}".`,
      );
    }
    if (
      effectiveReportOut !== null &&
      canonicalReportOut !== null &&
      anyPathsOverlap(bundleCandidates, [effectiveReportOut, canonicalReportOut])
    ) {
      throw new Error(
        `Refusing --bundle-out "${canonicalBundleOut}" overlapping release report --report-out "${effectiveReportOut}".`,
      );
    }
    if (existingBundleStat !== null && !bundleForce) {
      throw new Error(
        `Refusing to overwrite existing --bundle-out directory "${canonicalBundleOut}" (pass --bundle-force to replace it atomically).`,
      );
    }
    effectiveBundleOut = canonicalBundleOut;
  }

  const rawSummaryOutInput: unknown = safeReadProp(
    rawOptions,
    'summaryOut',
    'cut options.summaryOut',
  );
  const rawSummaryOut: unknown = rawSummaryOutInput !== undefined ? rawSummaryOutInput : null;
  let resolvedSummaryOut: string | null = null;
  let effectiveSummaryOut: string | null = null;
  let canonicalSummaryOut: string | null = null;
  if (rawSummaryOut !== null) {
    if (
      typeof rawSummaryOut !== 'string' ||
      rawSummaryOut.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawSummaryOut)
    ) {
      throw new Error('Option --summary-out requires a non-empty valid path.');
    }
    assertRawSummaryOutNotDirPath(rawSummaryOut);
    assertNoForbiddenWindowsPrefix(rawSummaryOut, '--summary-out');
    resolvedSummaryOut = path.resolve(resolvedRepoRoot, rawSummaryOut);
    if (CONTROL_CHARS_RE.test(resolvedSummaryOut)) {
      throw new Error('Option --summary-out requires a non-empty valid path.');
    }
    const summaryBasename = path.basename(resolvedSummaryOut);
    assertValidSummaryMarkdownFilename(summaryBasename);
    assertSafeWindowsDirSegments(rawSummaryOut, rawSummaryOut, '--summary-out');
    assertSafeWindowsDirSegments(resolvedSummaryOut, rawSummaryOut, '--summary-out');

    // Top-down symlink/junction ancestor check BEFORE assertSafeOutDir and BEFORE target lstatSync.
    assertNoForbiddenSymlinkAncestorForSummaryOut(resolvedSummaryOut, resolvedSummaryOut);

    const safeSummaryParent = assertSafeOutDir(path.dirname(resolvedSummaryOut), resolvedRepoRoot);
    const candidateSummaryOut = path.join(safeSummaryParent, summaryBasename);
    assertSafeArchiveTargetFile(candidateSummaryOut, 'release summary --summary-out');
    canonicalSummaryOut = resolveCanonicalThroughExistingAncestor(candidateSummaryOut);
    assertSafeWindowsDirSegments(canonicalSummaryOut, resolvedSummaryOut, '--summary-out');
    assertNoForbiddenSymlinkAncestorForSummaryOut(canonicalSummaryOut, resolvedSummaryOut);
    assertSafeArchiveTargetFile(canonicalSummaryOut, 'release summary --summary-out');

    const summaryCandidates = [resolvedSummaryOut, candidateSummaryOut, canonicalSummaryOut];
    if (anyPathsOverlap(summaryCandidates, [safeOutDir, canonicalOutDir])) {
      throw new Error(
        `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping build --out-dir "${safeOutDir}".`,
      );
    }
    if (effectiveOutFile !== null && canonicalOutFile !== null && canonicalOutSha !== null) {
      if (
        anyPathsOverlap(summaryCandidates, [
          effectiveOutFile,
          `${effectiveOutFile}.sha256`,
          canonicalOutFile,
          canonicalOutSha,
        ])
      ) {
        throw new Error(
          `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping archive output --out "${effectiveOutFile}".`,
        );
      }
    } else if (effectiveReleaseDir !== null && canonicalReleaseDir !== null) {
      // Reject releaseDir inside/equal to summaryOut while allowing sibling .vite/release/summary.md.
      const targetReleaseDir = effectiveReleaseDir;
      const targetCanonicalReleaseDir = canonicalReleaseDir;
      for (const cand of summaryCandidates) {
        if (
          isSameOrSubpath(cand, targetReleaseDir) ||
          isSameOrSubpath(cand, targetCanonicalReleaseDir)
        ) {
          throw new Error(
            `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping archive output --release-dir "${targetReleaseDir}".`,
          );
        }
      }
      if (
        predictedDefaultArchive !== null &&
        canonicalPredictedArchive !== null &&
        canonicalPredictedSha !== null &&
        anyPathsOverlap(summaryCandidates, [
          predictedDefaultArchive,
          `${predictedDefaultArchive}.sha256`,
          canonicalPredictedArchive,
          canonicalPredictedSha,
        ])
      ) {
        throw new Error(
          `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping expected archive output "${predictedDefaultArchive}".`,
        );
      }
    }
    if (
      resolvedDiffBase !== null &&
      canonicalDiffBase !== null &&
      anyPathsOverlap(summaryCandidates, [resolvedDiffBase, canonicalDiffBase])
    ) {
      throw new Error(
        `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping --diff-base "${resolvedDiffBase}".`,
      );
    }
    if (
      effectiveSmokeScreenshotsDir !== null &&
      canonicalSmokeScreenshotsDir !== null &&
      anyPathsOverlap(summaryCandidates, [
        effectiveSmokeScreenshotsDir,
        canonicalSmokeScreenshotsDir,
      ])
    ) {
      throw new Error(
        `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}".`,
      );
    }
    if (
      effectiveReportOut !== null &&
      canonicalReportOut !== null &&
      anyPathsOverlap(summaryCandidates, [effectiveReportOut, canonicalReportOut])
    ) {
      throw new Error(
        `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping release report --report-out "${effectiveReportOut}".`,
      );
    }
    if (
      resolvedBundleOut !== null &&
      effectiveBundleOut !== null &&
      canonicalBundleOut !== null &&
      anyPathsOverlap(summaryCandidates, [
        resolvedBundleOut,
        effectiveBundleOut,
        canonicalBundleOut,
      ])
    ) {
      throw new Error(
        `Refusing release summary --summary-out "${candidateSummaryOut}" overlapping --bundle-out "${effectiveBundleOut}".`,
      );
    }
    effectiveSummaryOut = canonicalSummaryOut;
  }

  const checkAborted = (): void => {
    if (validatedSignal?.aborted) {
      throw new Error('Release cut aborted by signal.');
    }
  };
  checkAborted();

  if (runners.runPreflight === undefined) {
    const innerFlag = process.env['NIGHTCODEX_PREFLIGHT_INNER']?.trim().toLowerCase();
    if (innerFlag === '1' || innerFlag === 'true') {
      throw new Error(
        'Refusing recursive release cut execution while NIGHTCODEX_PREFLIGHT_INNER is set.',
      );
    }
  }

  const steps: CutStepRecord[] = [];
  let doctorReport: ReleaseDoctorReport | null = null;
  let budgetCeilingEval: BudgetUtilizationCeilingEvaluation | null = null;
  let preflightReport: ReleasePreflightReport | null = null;
  let packReport: ReleasePackReport | null = null;
  let verifyReport: ReleaseVerifyReport | null = null;
  let stage3VerifiedManifest: VerifiedArchiveManifestInfo | null = null;
  let diffReport: ReleaseDiffReport | null = null;
  let smokeReport: PreviewSmokeReport | null = null;
  let packStepPassed = false;
  let reportOutConflictBlocked = false;
  let summaryOutConflictBlocked = false;
  let haltedByStage: CutStageId | null = null;

  const pushSkipped = (id: CutStageId, label: string, reason: string): void => {
    steps.push({
      id,
      label,
      status: 'skipped',
      ok: true,
      durationMs: 0,
      summary: `SKIPPED (${reason})`,
      errors: [],
    });
  };

  const finalizeReport = (): ReleaseCutReport => {
    checkAborted();
    const failureReasons: string[] = [];
    for (const step of steps) {
      if (step.status === 'failed') {
        const firstErr = step.errors[0];
        failureReasons.push(
          `[${step.id}] ${step.summary}${firstErr !== undefined ? `: ${firstErr}` : ''}`,
        );
      }
    }

    const verifiedPack = packStepPassed && packReport !== null && packReport.ok ? packReport : null;
    const verifiedVerify = verifyReport !== null && verifyReport.ok ? verifyReport : null;

    const report: ReleaseCutReport = {
      ok: failureReasons.length === 0,
      mode,
      repoRoot: resolvedRepoRoot,
      outDir: safeOutDir,
      releaseDir: effectiveReleaseDir,
      outFile: effectiveOutFile,
      reportOutPath: reportOutConflictBlocked ? null : effectiveReportOut,
      ...(summaryOutConflictBlocked ? { summaryOutPath: null } : {}),
      bundleOut: effectiveBundleOut,
      archivePath: verifiedPack !== null ? nonEmptyString(verifiedPack.archivePath) : null,
      sha256FilePath: verifiedPack !== null ? nonEmptyString(verifiedPack.sha256FilePath) : null,
      archiveSha256: verifiedPack !== null ? nonEmptyString(verifiedPack.archiveSha256) : null,
      aggregateSha256:
        (verifiedPack !== null ? nonEmptyString(verifiedPack.aggregateSha256) : null) ??
        nonEmptyString(preflightReport?.buildSummary?.aggregateSha256) ??
        null,
      packageName:
        (verifiedPack !== null ? nonEmptyString(verifiedPack.packageName) : null) ??
        (verifiedVerify !== null ? nonEmptyString(verifiedVerify.packageName) : null),
      packageVersion:
        (verifiedPack !== null ? nonEmptyString(verifiedPack.packageVersion) : null) ??
        (verifiedVerify !== null ? nonEmptyString(verifiedVerify.packageVersion) : null),
      wallDurationMs: roundMs(performance.now() - wallStart),
      steps,
      ...(doctor ? { doctor: doctorReport } : {}),
      ...(maxBudgetPct !== null
        ? { maxBudgetPct, budgetCeiling: budgetCeilingEval }
        : {}),
      preflight: preflightReport,
      pack: packReport,
      verifyArchive: verifyReport,
      diff: diffReport,
      smoke: smokeReport,
      ...(effectiveBundleOut === null || failureReasons.length > 0 ? { bundle: null } : {}),
      failureReasons,
    };

    if (effectiveReportOut !== null && canonicalReportOut !== null && !reportOutConflictBlocked) {
      checkAborted();
      if (packReport !== null) {
        const packedArchivePath = nonEmptyString(packReport.archivePath);
        if (
          packedArchivePath !== null &&
          pathsOverlap(
            resolveCanonicalThroughExistingAncestor(packedArchivePath),
            canonicalReportOut,
          )
        ) {
          throw new Error(
            `Refusing release report --report-out "${effectiveReportOut}" overlapping packed archive "${packedArchivePath}".`,
          );
        }
        const packedShaPath = nonEmptyString(packReport.sha256FilePath);
        if (
          packedShaPath !== null &&
          pathsOverlap(
            resolveCanonicalThroughExistingAncestor(packedShaPath),
            canonicalReportOut,
          )
        ) {
          throw new Error(
            `Refusing release report --report-out "${effectiveReportOut}" overlapping packed archive checksum "${packedShaPath}".`,
          );
        }
      }
      writeCutReportAtomic(
        effectiveReportOut,
        path.dirname(canonicalReportOut),
        report,
        resolvedRepoRoot,
      );
    }

    const tryCanonical = (targetPath: string | null): string | null => {
      const clean = nonEmptyString(targetPath);
      if (clean === null) {
        return null;
      }
      try {
        return resolveCanonicalThroughExistingAncestor(clean);
      } catch {
        return null;
      }
    };

    const persistFailedReportOnDisk = (
      failedReport: ReleaseCutReport,
      stageTag: 'verify-receipt' | 'bundle' | 'summary-out',
    ): ReleaseCutReport => {
      if (effectiveReportOut === null || canonicalReportOut === null || reportOutConflictBlocked) {
        return failedReport;
      }
      try {
        writeCutReportAtomic(
          effectiveReportOut,
          path.dirname(canonicalReportOut),
          failedReport,
          resolvedRepoRoot,
        );
        return failedReport;
      } catch (writeErr: unknown) {
        const writeMsg = formatUnknownError(writeErr);
        return {
          ...failedReport,
          failureReasons: [
            ...failedReport.failureReasons,
            `[${stageTag}] FAIL (failed to update receipt on disk): ${writeMsg}`,
          ],
        };
      }
    };

    const stage3VerifiedArchiveHint =
      runners.verifyArchive === undefined &&
      verifiedVerify !== null &&
      verifiedVerify.ok &&
      verifiedVerify.budgetsOk
        ? {
            archiveSha256: verifiedVerify.archiveSha256,
            archiveVerify: verifiedVerify,
            ...(stage3VerifiedManifest !== null
              ? { verifiedManifest: stage3VerifiedManifest }
              : {}),
          }
        : undefined;

    let currentReport: ReleaseCutReport = report;
    let summaryOutPreStage7Failed = false;
    let stage7PublishedBundleDir: string | null = null;
    let stage7PriorBundleBackupDir: string | null = null;

    const preflightSummaryOutLive = (bundleDirCandidate: string | null): void => {
      if (
        effectiveSummaryOut === null ||
        canonicalSummaryOut === null ||
        resolvedSummaryOut === null
      ) {
        return;
      }
      assertNoForbiddenSymlinkAncestorForSummaryOut(resolvedSummaryOut, resolvedSummaryOut);
      const summaryBasename = path.basename(effectiveSummaryOut);
      const safeParentDir = assertSafeOutDir(path.dirname(effectiveSummaryOut), resolvedRepoRoot);
      const preCanonicalParent = resolveCanonicalThroughExistingAncestor(safeParentDir);
      if (!pathsEqual(preCanonicalParent, path.dirname(canonicalSummaryOut))) {
        throw new Error(
          `Refusing release summary --summary-out "${effectiveSummaryOut}": canonical parent directory changed before write.`,
        );
      }
      const candidateFinalPath = path.join(preCanonicalParent, summaryBasename);
      assertNoForbiddenSymlinkAncestorForSummaryOut(candidateFinalPath, effectiveSummaryOut);
      assertSafeArchiveTargetFile(effectiveSummaryOut, 'release summary --summary-out');
      assertSafeArchiveTargetFile(candidateFinalPath, 'release summary --summary-out');

      const liveSummaryCandidates = [
        resolvedSummaryOut,
        effectiveSummaryOut,
        canonicalSummaryOut,
        candidateFinalPath,
      ];

      const packedArchivePath = nonEmptyString(packReport?.archivePath);
      if (
        packedArchivePath !== null &&
        anyPathsOverlap(liveSummaryCandidates, [
          packedArchivePath,
          resolveCanonicalThroughExistingAncestor(packedArchivePath),
        ])
      ) {
        throw new Error(
          `Refusing release summary --summary-out "${effectiveSummaryOut}" overlapping packed archive "${packedArchivePath}".`,
        );
      }
      const packedShaPath = nonEmptyString(packReport?.sha256FilePath);
      if (
        packedShaPath !== null &&
        anyPathsOverlap(liveSummaryCandidates, [
          packedShaPath,
          resolveCanonicalThroughExistingAncestor(packedShaPath),
        ])
      ) {
        throw new Error(
          `Refusing release summary --summary-out "${effectiveSummaryOut}" overlapping packed archive checksum "${packedShaPath}".`,
        );
      }

      const liveShots = smokeReport?.rootPreview.screenshots ?? null;
      if (liveShots !== null) {
        const shotDir = nonEmptyString(liveShots.outputDir);
        if (
          shotDir !== null &&
          anyPathsOverlap(liveSummaryCandidates, [
            shotDir,
            resolveCanonicalThroughExistingAncestor(shotDir),
          ])
        ) {
          throw new Error(
            `Refusing release summary --summary-out "${effectiveSummaryOut}" overlapping smoke screenshots directory "${shotDir}".`,
          );
        }
        for (const shotFile of liveShots.files) {
          const shotPath = nonEmptyString(shotFile.filePath);
          if (
            shotPath !== null &&
            anyPathsOverlap(liveSummaryCandidates, [
              shotPath,
              resolveCanonicalThroughExistingAncestor(shotPath),
            ])
          ) {
            throw new Error(
              `Refusing release summary --summary-out "${effectiveSummaryOut}" overlapping smoke screenshot "${shotPath}".`,
            );
          }
        }
      }

      const cleanBundleOut = nonEmptyString(bundleDirCandidate);
      if (
        cleanBundleOut !== null &&
        anyPathsOverlap(liveSummaryCandidates, [
          cleanBundleOut,
          resolveCanonicalThroughExistingAncestor(cleanBundleOut),
        ])
      ) {
        throw new Error(
          `Refusing release summary --summary-out "${effectiveSummaryOut}" overlapping --bundle-out "${cleanBundleOut}".`,
        );
      }
    };

    const rollbackStage7BundleOnFailure = (): string | null => {
      let rollbackErr: string | null = null;
      const targetDir = stage7PublishedBundleDir ?? canonicalBundleOut;
      const hadPublished = stage7PublishedBundleDir !== null;
      const hadBackup = stage7PriorBundleBackupDir !== null;
      if ((hadPublished || hadBackup) && targetDir !== null) {
        try {
          let stat: fs.Stats | null = null;
          try {
            stat = fs.lstatSync(targetDir);
          } catch (statErr: unknown) {
            if ((statErr as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw statErr;
            }
          }
          if (stat !== null && !stat.isSymbolicLink() && stat.isDirectory()) {
            const safeTarget = assertSafeOutDir(targetDir, resolvedRepoRoot);
            fs.rmSync(safeTarget, { recursive: true, force: true });
          }
        } catch (rmErr: unknown) {
          rollbackErr = formatUnknownError(rmErr);
        }
        stage7PublishedBundleDir = null;
      }
      if (stage7PriorBundleBackupDir !== null && canonicalBundleOut !== null) {
        const backupDir = stage7PriorBundleBackupDir;
        try {
          fs.renameSync(backupDir, canonicalBundleOut);
          stage7PriorBundleBackupDir = null;
        } catch (restoreErr: unknown) {
          const restoreMsg = formatUnknownError(restoreErr);
          rollbackErr = rollbackErr !== null ? `${rollbackErr}; ${restoreMsg}` : restoreMsg;
        }
      }
      return rollbackErr;
    };

    const cleanupStage7PriorBundleBackup = (): void => {
      if (stage7PriorBundleBackupDir !== null) {
        const backupDir = stage7PriorBundleBackupDir;
        stage7PriorBundleBackupDir = null;
        try {
          fs.rmSync(backupDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup of prior bundle backup after Stage 8 commits.
        }
      }
    };

    const runPostCutStages = (): ReleaseCutReport => {
    if (verifyReceipt && effectiveReportOut !== null && canonicalReportOut !== null && !reportOutConflictBlocked) {
      if (!report.ok) {
        return {
          ...report,
          wallDurationMs: roundMs(performance.now() - wallStart),
          receiptVerification: null,
        };
      }

      checkAborted();
      const verifyReceiptFn = runners.verifyReceipt ?? verifyReleaseReceipt;
      try {
        const receiptVerification = verifyReceiptFn({
          receiptPath: effectiveReportOut,
          requireFull: mode === 'full',
          requireSmoke: smoke,
          requireScreenshots: effectiveSmokeScreenshotsDir !== null,
          ...(runners.verifyReceipt === undefined && stage3VerifiedArchiveHint !== undefined
            ? { preVerifiedArchive: stage3VerifiedArchiveHint }
            : {}),
        });
        checkAborted();

        if (receiptVerification.ok) {
          const verifyProvenanceErrors: string[] = [];
          if (receiptVerification.errors.length > 0) {
            verifyProvenanceErrors.push(
              `verifyReceipt returned ok=true with ${receiptVerification.errors.length} error(s).`,
            );
          }
          if (receiptVerification.resolutionMode !== 'in-place') {
            verifyProvenanceErrors.push(
              `verifyReceipt resolutionMode mismatch: expected "in-place", got "${receiptVerification.resolutionMode}".`,
            );
          }
          if (receiptVerification.bundleDir !== null) {
            verifyProvenanceErrors.push(
              `verifyReceipt returned unexpected bundleDir "${receiptVerification.bundleDir}" in in-place mode.`,
            );
          }
          const verifiedReceiptCanonical = tryCanonical(receiptVerification.receiptPath);
          if (
            verifiedReceiptCanonical === null ||
            !pathsEqual(verifiedReceiptCanonical, canonicalReportOut)
          ) {
            verifyProvenanceErrors.push(
              `verifyReceipt receiptPath mismatch: expected "${canonicalReportOut}", got "${receiptVerification.receiptPath}".`,
            );
          }
          if (receiptVerification.receiptMode !== mode) {
            verifyProvenanceErrors.push(
              `verifyReceipt receiptMode mismatch: expected "${mode}", got "${String(receiptVerification.receiptMode)}".`,
            );
          }
          if (
            receiptVerification.packageName !== report.packageName ||
            receiptVerification.packageVersion !== report.packageVersion
          ) {
            verifyProvenanceErrors.push(
              `verifyReceipt package identity mismatch: expected "${String(report.packageName)}@${String(report.packageVersion)}", got "${String(receiptVerification.packageName)}@${String(receiptVerification.packageVersion)}".`,
            );
          }
          if (
            report.archiveSha256 === null ||
            receiptVerification.archiveSha256 !== report.archiveSha256
          ) {
            verifyProvenanceErrors.push(
              `verifyReceipt archiveSha256 mismatch: expected "${String(report.archiveSha256)}", got "${String(receiptVerification.archiveSha256)}".`,
            );
          }
          if (
            report.aggregateSha256 === null ||
            receiptVerification.aggregateSha256 !== report.aggregateSha256
          ) {
            verifyProvenanceErrors.push(
              `verifyReceipt aggregateSha256 mismatch: expected "${String(report.aggregateSha256)}", got "${String(receiptVerification.aggregateSha256)}".`,
            );
          }
          const expectedArchiveCanonical =
            report.archivePath !== null ? tryCanonical(report.archivePath) : null;
          const verifiedArchiveCanonical =
            receiptVerification.archivePath !== null
              ? tryCanonical(receiptVerification.archivePath)
              : null;
          if (
            expectedArchiveCanonical === null ||
            verifiedArchiveCanonical === null ||
            !pathsEqual(verifiedArchiveCanonical, expectedArchiveCanonical)
          ) {
            verifyProvenanceErrors.push(
              `verifyReceipt archivePath mismatch: expected "${String(report.archivePath)}", got "${String(receiptVerification.archivePath)}".`,
            );
          }
          const expectedShaCanonical =
            report.sha256FilePath !== null ? tryCanonical(report.sha256FilePath) : null;
          const verifiedShaCanonical =
            receiptVerification.sha256FilePath !== null
              ? tryCanonical(receiptVerification.sha256FilePath)
              : null;
          if (
            expectedShaCanonical === null ||
            verifiedShaCanonical === null ||
            !pathsEqual(verifiedShaCanonical, expectedShaCanonical)
          ) {
            verifyProvenanceErrors.push(
              `verifyReceipt sha256FilePath mismatch: expected "${String(report.sha256FilePath)}", got "${String(receiptVerification.sha256FilePath)}".`,
            );
          }
          if (
            receiptVerification.archiveVerify === null ||
            !receiptVerification.archiveVerify.ok ||
            !receiptVerification.archiveVerify.budgetsOk ||
            receiptVerification.archiveVerify.archiveSha256 !== report.archiveSha256 ||
            receiptVerification.archiveVerify.aggregateSha256 !== report.aggregateSha256
          ) {
            verifyProvenanceErrors.push(
              'verifyReceipt archiveVerify summary missing, failed, or mismatched with release cut archive/build SHA-256.',
            );
          }
          if (receiptVerification.smokeIncluded !== smoke) {
            verifyProvenanceErrors.push(
              `verifyReceipt smokeIncluded mismatch: expected ${String(smoke)}, got ${String(receiptVerification.smokeIncluded)}.`,
            );
          }
          if (
            !receiptVerification.screenshots.ok ||
            receiptVerification.screenshots.errors.length > 0
          ) {
            verifyProvenanceErrors.push(
              `verifyReceipt screenshots reported ok=${String(receiptVerification.screenshots.ok)} with ${receiptVerification.screenshots.errors.length} error(s).`,
            );
          }
          if (effectiveSmokeScreenshotsDir !== null && canonicalSmokeScreenshotsDir !== null) {
            const verifiedShotDir =
              receiptVerification.screenshots.resolvedDir !== null
                ? tryCanonical(receiptVerification.screenshots.resolvedDir)
                : null;
            const hasAllThreeKinds =
              receiptVerification.screenshots.files.length === 3 &&
              (['explore', 'battle', 'final'] as const).every((kind) =>
                receiptVerification.screenshots.files.some((f) => f.kind === kind && f.ok),
              );
            if (
              !receiptVerification.screenshots.checked ||
              !receiptVerification.screenshots.required ||
              !hasAllThreeKinds ||
              verifiedShotDir === null ||
              !pathsEqual(verifiedShotDir, canonicalSmokeScreenshotsDir)
            ) {
              verifyProvenanceErrors.push(
                `verifyReceipt screenshots provenance mismatch for required dir "${canonicalSmokeScreenshotsDir}".`,
              );
            }
          }

          if (verifyProvenanceErrors.length === 0) {
            currentReport = {
              ...report,
              wallDurationMs: roundMs(performance.now() - wallStart),
              receiptVerification,
            };
          } else {
            const combinedErrors = [...receiptVerification.errors, ...verifyProvenanceErrors];
            const normalizedVerification: ReleaseReceiptVerifyReport = {
              ...receiptVerification,
              ok: false,
              errors: combinedErrors,
            };
            const firstMismatch = combinedErrors[0] ?? 'verifyReceipt provenance mismatch.';
            return persistFailedReportOnDisk(
              {
                ...report,
                ok: false,
                wallDurationMs: roundMs(performance.now() - wallStart),
                bundleOut: effectiveBundleOut,
                bundle: null,
                receiptVerification: normalizedVerification,
                failureReasons: [
                  ...report.failureReasons,
                  `[verify-receipt] FAIL (${combinedErrors.length} error(s)): ${firstMismatch}`,
                ],
              },
              'verify-receipt',
            );
          }
        } else {
          const firstErr =
            receiptVerification.errors[0] ?? 'Receipt verification reported ok=false.';
          return persistFailedReportOnDisk(
            {
              ...report,
              ok: false,
              wallDurationMs: roundMs(performance.now() - wallStart),
              bundleOut: effectiveBundleOut,
              bundle: null,
              receiptVerification,
              failureReasons: [
                ...report.failureReasons,
                `[verify-receipt] FAIL (${receiptVerification.errors.length} error(s)): ${firstErr}`,
              ],
            },
            'verify-receipt',
          );
        }
      } catch (err: unknown) {
        if (signal?.aborted) {
          throw err;
        }
        const msg = formatUnknownError(err);
        return persistFailedReportOnDisk(
          {
            ...report,
            ok: false,
            wallDurationMs: roundMs(performance.now() - wallStart),
            bundleOut: effectiveBundleOut,
            bundle: null,
            receiptVerification: null,
            failureReasons: [...report.failureReasons, `[verify-receipt] FAIL: ${msg}`],
          },
          'verify-receipt',
        );
      }
    }

    if (
      effectiveBundleOut !== null &&
      canonicalBundleOut !== null &&
      resolvedBundleOut !== null
    ) {
      if (!currentReport.ok) {
        return {
          ...currentReport,
          bundleOut: effectiveBundleOut,
          bundle: null,
        };
      }

      checkAborted();
      let tempReceiptDir: string | null = null;
      try {
        // Pre-bundle TOCTOU & dynamic overlap guards (strictly top-down ancestor check + live target check).
        assertNoForbiddenSymlinkAncestorForBundleOut(resolvedBundleOut, resolvedRepoRoot);
        const liveCanonicalBundleOut = assertSafeOutDir(resolvedBundleOut, resolvedRepoRoot);
        assertSafeWindowsDirSegments(liveCanonicalBundleOut, resolvedBundleOut, '--bundle-out');
        if (!pathsEqual(liveCanonicalBundleOut, canonicalBundleOut)) {
          throw new Error(
            `Refusing --bundle-out "${effectiveBundleOut}": canonical target changed during cut.`,
          );
        }

        // Re-check live target before creating ephemeral temp receipt dir (closes mid-flight creation TOCTOU!).
        let liveBundleStat: fs.Stats | null = null;
        try {
          liveBundleStat = fs.lstatSync(liveCanonicalBundleOut);
        } catch (err: unknown) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code !== 'ENOENT') {
            throw new Error(
              `Refusing --bundle-out "${effectiveBundleOut}": cannot inspect target (${formatUnknownError(err)}).`,
            );
          }
        }
        if (liveBundleStat !== null) {
          if (liveBundleStat.isSymbolicLink() || !liveBundleStat.isDirectory()) {
            throw new Error(
              `Refusing --bundle-out "${effectiveBundleOut}": target is no longer a regular directory.`,
            );
          }
          if (!bundleForce) {
            throw new Error(
              `Refusing to overwrite existing --bundle-out directory "${effectiveBundleOut}" created during cut (pass --bundle-force to replace it atomically).`,
            );
          }
        }

        const packedArchivePath = nonEmptyString(packReport?.archivePath);
        const packedShaPath = nonEmptyString(packReport?.sha256FilePath);
        if (
          packedArchivePath !== null &&
          pathsOverlap(
            resolveCanonicalThroughExistingAncestor(packedArchivePath),
            liveCanonicalBundleOut,
          )
        ) {
          throw new Error(
            `Refusing --bundle-out "${effectiveBundleOut}" overlapping packed archive "${packedArchivePath}".`,
          );
        }
        if (
          packedShaPath !== null &&
          pathsOverlap(
            resolveCanonicalThroughExistingAncestor(packedShaPath),
            liveCanonicalBundleOut,
          )
        ) {
          throw new Error(
            `Refusing --bundle-out "${effectiveBundleOut}" overlapping packed checksum "${packedShaPath}".`,
          );
        }
        const liveShots = smokeReport?.rootPreview.screenshots ?? null;
        if (liveShots !== null) {
          const shotDir = nonEmptyString(liveShots.outputDir);
          if (
            shotDir !== null &&
            pathsOverlap(resolveCanonicalThroughExistingAncestor(shotDir), liveCanonicalBundleOut)
          ) {
            throw new Error(
              `Refusing --bundle-out "${effectiveBundleOut}" overlapping smoke screenshots directory "${shotDir}".`,
            );
          }
          for (const shotFile of liveShots.files) {
            const shotPath = nonEmptyString(shotFile.filePath);
            if (
              shotPath !== null &&
              pathsOverlap(resolveCanonicalThroughExistingAncestor(shotPath), liveCanonicalBundleOut)
            ) {
              throw new Error(
                `Refusing --bundle-out "${effectiveBundleOut}" overlapping smoke screenshot "${shotPath}".`,
              );
            }
          }
        }

        // If --summary-out is active, preflight ALL live Stage 8 checks BEFORE publishing --bundle-out
        // (prevents creating or overwriting --bundle-out when Stage 8 is already guaranteed to fail).
        if (
          effectiveSummaryOut !== null &&
          canonicalSummaryOut !== null &&
          resolvedSummaryOut !== null &&
          !summaryOutConflictBlocked
        ) {
          try {
            preflightSummaryOutLive(effectiveBundleOut);
          } catch (summaryErr: unknown) {
            if (validatedSignal?.aborted) {
              throw summaryErr;
            }
            summaryOutPreStage7Failed = true;
            const msg = formatUnknownError(summaryErr);
            return persistFailedReportOnDisk(
              {
                ...currentReport,
                ok: false,
                wallDurationMs: roundMs(performance.now() - wallStart),
                bundleOut: effectiveBundleOut,
                bundle: null,
                summaryOutPath: null,
                failureReasons: [...currentReport.failureReasons, `[summary-out] FAIL: ${msg}`],
              },
              'summary-out',
            );
          }
        }

        // Under --bundle-force, stash an existing prior bundle atomically so an in-Stage-7
        // provenance/abort failure or Stage 8 write failure restores the prior bundle intact.
        if (liveBundleStat !== null && bundleForce) {
          const backupNonce = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
          const backupDir = path.join(
            path.dirname(liveCanonicalBundleOut),
            `.tmp-cut-bundle-prev-${process.pid}-${backupNonce}`,
          );
          fs.renameSync(liveCanonicalBundleOut, backupDir);
          stage7PriorBundleBackupDir = backupDir;
        }

        let sourceReceiptPath: string;
        let canonicalSourceReceiptPath: string;
        if (effectiveReportOut !== null && canonicalReportOut !== null && !reportOutConflictBlocked) {
          sourceReceiptPath = effectiveReportOut;
          canonicalSourceReceiptPath = canonicalReportOut;
        } else {
          checkAborted();
          const canonicalTmpRoot = safeRealpath(os.tmpdir());
          tempReceiptDir = fs.mkdtempSync(
            path.join(canonicalTmpRoot, 'nightcodex-cut-bundle-receipt-'),
          );
          const canonicalTempDir = resolveStrictRealpath(tempReceiptDir);
          if (pathsOverlap(canonicalTempDir, liveCanonicalBundleOut)) {
            throw new Error(
              `Refusing ephemeral receipt directory "${canonicalTempDir}" overlapping --bundle-out "${effectiveBundleOut}".`,
            );
          }
          const tempReceiptPath = path.join(canonicalTempDir, 'receipt.json');
          writeCutReportAtomic(tempReceiptPath, canonicalTempDir, report, resolvedRepoRoot);
          sourceReceiptPath = tempReceiptPath;
          canonicalSourceReceiptPath = resolveStrictRealpath(tempReceiptPath);
        }

        checkAborted();
        const bundleArtifactsFn = runners.bundleArtifacts ?? bundleReleaseArtifacts;
        const bundleReport = bundleArtifactsFn({
          receiptPath: sourceReceiptPath,
          outDir: canonicalBundleOut,
          requireFull: mode === 'full',
          requireSmoke: smoke,
          requireScreenshots: smoke && effectiveSmokeScreenshotsDir !== null,
          force: bundleForce,
          repoRoot: resolvedRepoRoot,
          ...(runners.bundleArtifacts === undefined && stage3VerifiedArchiveHint !== undefined
            ? { preVerifiedArchive: stage3VerifiedArchiveHint }
            : {}),
        });
        if (
          isPlainObject(bundleReport) &&
          safeReadProp(bundleReport, 'ok', 'bundleReport.ok') === true
        ) {
          const rawReportedOut = safeReadProp(bundleReport, 'outDir', 'bundleReport.outDir');
          const reportedOut = typeof rawReportedOut === 'string' ? tryCanonical(rawReportedOut) : null;
          if (reportedOut !== null && pathsEqual(reportedOut, canonicalBundleOut)) {
            stage7PublishedBundleDir = canonicalBundleOut;
          }
        }
        checkAborted();

        if (bundleReport.ok) {
          const bundleProvenanceErrors: string[] = [];
          if (bundleReport.errors.length > 0) {
            bundleProvenanceErrors.push(
              `bundleArtifacts returned ok=true with ${bundleReport.errors.length} error(s).`,
            );
          }
          const reportedBundleOutCanonical = tryCanonical(bundleReport.outDir);
          if (
            reportedBundleOutCanonical === null ||
            !pathsEqual(reportedBundleOutCanonical, canonicalBundleOut)
          ) {
            bundleProvenanceErrors.push(
              `bundleArtifacts outDir mismatch: expected "${canonicalBundleOut}", got "${formatUntrustedValue(bundleReport.outDir)}".`,
            );
          }
          const reportedSourceReceiptCanonical = tryCanonical(bundleReport.sourceReceiptPath);
          if (
            reportedSourceReceiptCanonical === null ||
            !pathsEqual(reportedSourceReceiptCanonical, canonicalSourceReceiptPath)
          ) {
            bundleProvenanceErrors.push(
              `bundleArtifacts sourceReceiptPath mismatch: expected "${canonicalSourceReceiptPath}", got "${formatUntrustedValue(bundleReport.sourceReceiptPath)}".`,
            );
          }

          const expectedArchiveBase =
            currentReport.archivePath !== null ? path.basename(currentReport.archivePath) : null;
          const expectedShaBase =
            currentReport.sha256FilePath !== null
              ? path.basename(currentReport.sha256FilePath)
              : null;
          const bundledFileChecks: readonly {
            readonly label: string;
            readonly value: string;
            readonly expectedBasename: string | null;
          }[] = [
            { label: 'receiptPath', value: bundleReport.receiptPath, expectedBasename: 'receipt.json' },
            { label: 'archivePath', value: bundleReport.archivePath, expectedBasename: expectedArchiveBase },
            { label: 'sha256FilePath', value: bundleReport.sha256FilePath, expectedBasename: expectedShaBase },
            { label: 'releaseNotesPath', value: bundleReport.releaseNotesPath, expectedBasename: 'RELEASE_NOTES.md' },
            { label: 'sha256SumsPath', value: bundleReport.sha256SumsPath, expectedBasename: 'SHA256SUMS' },
          ];
          for (const check of bundledFileChecks) {
            const canonicalFile = tryCanonical(check.value);
            if (
              canonicalFile === null ||
              !isStrictSubpath(canonicalBundleOut, canonicalFile) ||
              !pathsEqual(path.dirname(canonicalFile), canonicalBundleOut) ||
              (check.expectedBasename !== null &&
                path.basename(canonicalFile) !== check.expectedBasename)
            ) {
              bundleProvenanceErrors.push(
                `bundleArtifacts ${check.label} "${formatUntrustedValue(check.value)}" does not match expected file directly inside "${canonicalBundleOut}".`,
              );
            }
          }

          if (bundleReport.receiptMode !== mode) {
            bundleProvenanceErrors.push(
              `bundleArtifacts receiptMode mismatch: expected "${mode}", got "${formatUntrustedValue(bundleReport.receiptMode)}".`,
            );
          }
          if (
            currentReport.packageName === null ||
            currentReport.packageVersion === null ||
            bundleReport.packageName !== currentReport.packageName ||
            bundleReport.packageVersion !== currentReport.packageVersion
          ) {
            bundleProvenanceErrors.push(
              `bundleArtifacts package identity mismatch: expected "${String(currentReport.packageName)}@${String(currentReport.packageVersion)}", got "${formatUntrustedValue(bundleReport.packageName)}@${formatUntrustedValue(bundleReport.packageVersion)}".`,
            );
          }
          if (
            currentReport.archiveSha256 === null ||
            !SHA256_HEX_RE.test(bundleReport.archiveSha256) ||
            bundleReport.archiveSha256 !== currentReport.archiveSha256
          ) {
            bundleProvenanceErrors.push(
              `bundleArtifacts archiveSha256 mismatch: expected "${String(currentReport.archiveSha256)}", got "${formatUntrustedValue(bundleReport.archiveSha256)}".`,
            );
          }
          if (
            currentReport.aggregateSha256 === null ||
            !SHA256_HEX_RE.test(bundleReport.aggregateSha256) ||
            bundleReport.aggregateSha256 !== currentReport.aggregateSha256
          ) {
            bundleProvenanceErrors.push(
              `bundleArtifacts aggregateSha256 mismatch: expected "${String(currentReport.aggregateSha256)}", got "${formatUntrustedValue(bundleReport.aggregateSha256)}".`,
            );
          }
          if (
            verifiedPack === null ||
            bundleReport.archiveBytes !== verifiedPack.archiveBytes ||
            (verifiedVerify !== null && bundleReport.archiveBytes !== verifiedVerify.archiveBytes)
          ) {
            bundleProvenanceErrors.push(
              `bundleArtifacts archiveBytes mismatch: expected ${String(verifiedPack?.archiveBytes)}, got ${formatUntrustedValue(bundleReport.archiveBytes)}.`,
            );
          }
          if (
            verifiedPack === null ||
            bundleReport.archiveFileCount !== verifiedPack.fileCount ||
            (verifiedVerify !== null && bundleReport.archiveFileCount !== verifiedVerify.fileCount)
          ) {
            bundleProvenanceErrors.push(
              `bundleArtifacts archiveFileCount mismatch: expected ${String(verifiedPack?.fileCount)}, got ${formatUntrustedValue(bundleReport.archiveFileCount)}.`,
            );
          }
          if (bundleReport.budgetsOk !== true) {
            bundleProvenanceErrors.push(
              `bundleArtifacts reported budgetsOk=${formatUntrustedValue(bundleReport.budgetsOk)}.`,
            );
          }
          if (bundleReport.smokeIncluded !== smoke) {
            bundleProvenanceErrors.push(
              `bundleArtifacts smokeIncluded mismatch: expected ${String(smoke)}, got ${formatUntrustedValue(bundleReport.smokeIncluded)}.`,
            );
          }

          const smokeHasScreenshots =
            smoke &&
            smokeReport !== null &&
            smokeReport.rootPreview.screenshots !== null;
          const expectedScreenshotCount =
            smoke && (effectiveSmokeScreenshotsDir !== null || smokeHasScreenshots) ? 3 : 0;
          if (bundleReport.screenshotCount !== expectedScreenshotCount) {
            bundleProvenanceErrors.push(
              `bundleArtifacts screenshotCount mismatch: expected ${expectedScreenshotCount}, got ${formatUntrustedValue(bundleReport.screenshotCount)}.`,
            );
          }
          if (expectedScreenshotCount === 3) {
            const canonicalScreensDir = tryCanonical(bundleReport.screensDir);
            const expectedScreensDir = path.join(canonicalBundleOut, 'screens');
            if (
              canonicalScreensDir === null ||
              !pathsEqual(canonicalScreensDir, expectedScreensDir)
            ) {
              bundleProvenanceErrors.push(
                `bundleArtifacts screensDir mismatch: expected "${expectedScreensDir}", got "${formatUntrustedValue(bundleReport.screensDir)}".`,
              );
            }
          } else if (bundleReport.screensDir !== null) {
            bundleProvenanceErrors.push(
              `bundleArtifacts returned unexpected screensDir "${formatUntrustedValue(bundleReport.screensDir)}" when no screenshots were captured.`,
            );
          }

          if (!SHA256_HEX_RE.test(bundleReport.sha256SumsSha256)) {
            bundleProvenanceErrors.push(
              `bundleArtifacts sha256SumsSha256 must be a 64-character lowercase hex string (got "${formatUntrustedValue(bundleReport.sha256SumsSha256)}").`,
            );
          }

          const expectedArtifactCount = 4 + expectedScreenshotCount;
          const expectedSmokeShotByKind = new Map<
            'explore' | 'battle' | 'final',
            { readonly filename: string; readonly bytes: number }
          >();
          const expectedSmokeShotBytesByRel = new Map<string, number>();
          if (expectedScreenshotCount === 3 && liveShots !== null) {
            for (const sf of liveShots.files) {
              expectedSmokeShotByKind.set(sf.kind, { filename: sf.filename, bytes: sf.bytes });
              expectedSmokeShotBytesByRel.set(`screens/${sf.filename}`, sf.bytes);
            }
          }

          if (bundleReport.artifacts.length !== expectedArtifactCount) {
            bundleProvenanceErrors.push(
              `bundleArtifacts artifact count mismatch: expected ${expectedArtifactCount}, got ${bundleReport.artifacts.length}.`,
            );
          } else {
            const archiveArtifacts = bundleReport.artifacts.filter((a) => a.kind === 'archive');
            const checksumArtifacts = bundleReport.artifacts.filter((a) => a.kind === 'checksum');
            const receiptArtifacts = bundleReport.artifacts.filter((a) => a.kind === 'receipt');
            const notesArtifacts = bundleReport.artifacts.filter((a) => a.kind === 'notes');
            const shotArtifacts = bundleReport.artifacts.filter((a) => a.kind === 'screenshot');
            const firstArchiveArtifact = archiveArtifacts[0];
            const firstChecksumArtifact = checksumArtifacts[0];
            const firstReceiptArtifact = receiptArtifacts[0];
            const firstNotesArtifact = notesArtifacts[0];
            const seenArtifactLower = new Set<string>();
            let allArtifactsWellFormed = true;
            for (const a of bundleReport.artifacts) {
              const lowerRel = a.relativePath.toLowerCase();
              if (
                a.relativePath.length === 0 ||
                seenArtifactLower.has(lowerRel) ||
                !SHA256_HEX_RE.test(a.sha256) ||
                !Number.isSafeInteger(a.bytes) ||
                a.bytes <= 0
              ) {
                allArtifactsWellFormed = false;
                break;
              }
              seenArtifactLower.add(lowerRel);
            }
            const seenShotBaseLower = new Set<string>();
            let allShotPathsValid = true;
            for (const a of shotArtifacts) {
              if (!a.relativePath.startsWith('screens/')) {
                allShotPathsValid = false;
                break;
              }
              const shotBase = a.relativePath.slice('screens/'.length);
              const lowerBase = shotBase.toLowerCase();
              if (!isCleanPngFilename(shotBase) || seenShotBaseLower.has(lowerBase)) {
                allShotPathsValid = false;
                break;
              }
              seenShotBaseLower.add(lowerBase);
              if (expectedSmokeShotBytesByRel.size > 0) {
                const expectedShotBytes = expectedSmokeShotBytesByRel.get(a.relativePath);
                if (expectedShotBytes === undefined || a.bytes !== expectedShotBytes) {
                  allShotPathsValid = false;
                  break;
                }
              }
            }
            if (
              expectedSmokeShotBytesByRel.size > 0 &&
              shotArtifacts.length !== expectedSmokeShotBytesByRel.size
            ) {
              allShotPathsValid = false;
            }
            if (
              !allArtifactsWellFormed ||
              !allShotPathsValid ||
              archiveArtifacts.length !== 1 ||
              firstArchiveArtifact === undefined ||
              expectedArchiveBase === null ||
              firstArchiveArtifact.relativePath !== expectedArchiveBase ||
              firstArchiveArtifact.sha256 !== currentReport.archiveSha256 ||
              (verifiedPack !== null && firstArchiveArtifact.bytes !== verifiedPack.archiveBytes) ||
              checksumArtifacts.length !== 1 ||
              firstChecksumArtifact === undefined ||
              expectedShaBase === null ||
              firstChecksumArtifact.relativePath !== expectedShaBase ||
              receiptArtifacts.length !== 1 ||
              firstReceiptArtifact === undefined ||
              firstReceiptArtifact.relativePath !== 'receipt.json' ||
              notesArtifacts.length !== 1 ||
              firstNotesArtifact === undefined ||
              firstNotesArtifact.relativePath !== 'RELEASE_NOTES.md' ||
              shotArtifacts.length !== expectedScreenshotCount
            ) {
              bundleProvenanceErrors.push(
                'bundleArtifacts artifact inventory is incomplete or mismatched with verified cut outputs.',
              );
            }
          }

          const mv = bundleReport.manifestVerification;
          let manifestEntriesMatch =
            mv.ok &&
            mv.errors.length === 0 &&
            nonEmptyString(mv.bundleDir) !== null &&
            mv.verifiedFileCount === expectedArtifactCount &&
            mv.entries.length === expectedArtifactCount &&
            bundleReport.artifacts.length === expectedArtifactCount;
          if (manifestEntriesMatch) {
            const entryByExact = new Map<string, string>();
            const seenEntryLower = new Set<string>();
            for (const entry of mv.entries) {
              const lowerPath = entry.relativePath.toLowerCase();
              if (
                entry.relativePath.length === 0 ||
                seenEntryLower.has(lowerPath) ||
                !SHA256_HEX_RE.test(entry.sha256)
              ) {
                manifestEntriesMatch = false;
                break;
              }
              seenEntryLower.add(lowerPath);
              entryByExact.set(entry.relativePath, entry.sha256);
            }
            if (manifestEntriesMatch) {
              for (const artifact of bundleReport.artifacts) {
                if (entryByExact.get(artifact.relativePath) !== artifact.sha256) {
                  manifestEntriesMatch = false;
                  break;
                }
              }
            }
          }
          if (!manifestEntriesMatch) {
            bundleProvenanceErrors.push(
              `bundleArtifacts manifestVerification failed or diverged from artifact inventory (${mv.verifiedFileCount}/${expectedArtifactCount} file(s), ${mv.entries.length} entries).`,
            );
          }

          const expectedSourceArchiveCanonical =
            currentReport.archivePath !== null ? tryCanonical(currentReport.archivePath) : null;
          const expectedSourceShaCanonical =
            currentReport.sha256FilePath !== null ? tryCanonical(currentReport.sha256FilePath) : null;

          const srcv = bundleReport.sourceVerification;
          const srcvReceiptCanonical = tryCanonical(srcv.receiptPath);
          const srcvArchiveCanonical =
            srcv.archivePath !== null ? tryCanonical(srcv.archivePath) : null;
          const srcvShaCanonical =
            srcv.sha256FilePath !== null ? tryCanonical(srcv.sha256FilePath) : null;
          if (
            !srcv.ok ||
            srcv.errors.length > 0 ||
            srcv.resolutionMode !== 'in-place' ||
            srcv.bundleDir !== null ||
            srcvReceiptCanonical === null ||
            !pathsEqual(srcvReceiptCanonical, canonicalSourceReceiptPath) ||
            srcv.receiptMode !== mode ||
            srcv.packageName !== currentReport.packageName ||
            srcv.packageVersion !== currentReport.packageVersion ||
            srcv.smokeIncluded !== smoke ||
            srcv.archiveSha256 !== currentReport.archiveSha256 ||
            srcv.aggregateSha256 !== currentReport.aggregateSha256 ||
            expectedSourceArchiveCanonical === null ||
            srcvArchiveCanonical === null ||
            !pathsEqual(srcvArchiveCanonical, expectedSourceArchiveCanonical) ||
            expectedSourceShaCanonical === null ||
            srcvShaCanonical === null ||
            !pathsEqual(srcvShaCanonical, expectedSourceShaCanonical) ||
            srcv.archiveVerify === null ||
            !srcv.archiveVerify.ok ||
            !srcv.archiveVerify.budgetsOk ||
            srcv.archiveVerify.archiveSha256 !== currentReport.archiveSha256 ||
            srcv.archiveVerify.aggregateSha256 !== currentReport.aggregateSha256 ||
            verifiedPack === null ||
            srcv.archiveVerify.archiveBytes !== verifiedPack.archiveBytes ||
            srcv.archiveVerify.fileCount !== verifiedPack.fileCount
          ) {
            bundleProvenanceErrors.push(
              'bundleArtifacts sourceVerification failed or diverged from verified release cut provenance.',
            );
          }
          if (!srcv.screenshots.ok || srcv.screenshots.errors.length > 0) {
            bundleProvenanceErrors.push(
              `bundleArtifacts sourceVerification screenshots reported ok=${String(srcv.screenshots.ok)} with ${srcv.screenshots.errors.length} error(s).`,
            );
          } else if (expectedScreenshotCount === 3) {
            const hasAllThreeSourceKinds =
              srcv.screenshots.files.length === 3 &&
              (['explore', 'battle', 'final'] as const).every((kind) => {
                const f = srcv.screenshots.files.find((entry) => entry.kind === kind && entry.ok);
                if (f === undefined || !isCleanPngFilename(f.filename)) {
                  return false;
                }
                const expectedShot = expectedSmokeShotByKind.get(kind);
                return (
                  expectedShot === undefined ||
                  (f.filename === expectedShot.filename && f.actualBytes === expectedShot.bytes)
                );
              });
            if (
              !srcv.screenshots.checked ||
              (effectiveSmokeScreenshotsDir !== null && !srcv.screenshots.required) ||
              !hasAllThreeSourceKinds
            ) {
              bundleProvenanceErrors.push(
                'bundleArtifacts sourceVerification screenshots provenance mismatch with smoke capture.',
              );
            }
          } else if (srcv.screenshots.checked) {
            bundleProvenanceErrors.push(
              'bundleArtifacts sourceVerification screenshots unexpectedly checked when none were captured.',
            );
          }

          const sv = bundleReport.stagedVerification;
          if (
            !sv.ok ||
            sv.errors.length > 0 ||
            sv.resolutionMode !== 'relocated' ||
            nonEmptyString(sv.bundleDir) === null ||
            path.basename(sv.receiptPath) !== 'receipt.json' ||
            sv.archivePath === null ||
            expectedArchiveBase === null ||
            path.basename(sv.archivePath) !== expectedArchiveBase ||
            sv.sha256FilePath === null ||
            expectedShaBase === null ||
            path.basename(sv.sha256FilePath) !== expectedShaBase ||
            sv.receiptMode !== mode ||
            sv.packageName !== currentReport.packageName ||
            sv.packageVersion !== currentReport.packageVersion ||
            sv.smokeIncluded !== smoke ||
            sv.archiveSha256 !== currentReport.archiveSha256 ||
            sv.aggregateSha256 !== currentReport.aggregateSha256 ||
            sv.archiveVerify === null ||
            !sv.archiveVerify.ok ||
            !sv.archiveVerify.budgetsOk ||
            sv.archiveVerify.archiveSha256 !== currentReport.archiveSha256 ||
            sv.archiveVerify.aggregateSha256 !== currentReport.aggregateSha256 ||
            verifiedPack === null ||
            sv.archiveVerify.archiveBytes !== verifiedPack.archiveBytes ||
            sv.archiveVerify.fileCount !== verifiedPack.fileCount
          ) {
            bundleProvenanceErrors.push(
              'bundleArtifacts stagedVerification failed or diverged from verified release cut provenance.',
            );
          }
          if (!sv.screenshots.ok || sv.screenshots.errors.length > 0) {
            bundleProvenanceErrors.push(
              `bundleArtifacts stagedVerification screenshots reported ok=${String(sv.screenshots.ok)} with ${sv.screenshots.errors.length} error(s).`,
            );
          } else if (expectedScreenshotCount === 3) {
            const hasAllThreeStagedKinds =
              sv.screenshots.files.length === 3 &&
              (['explore', 'battle', 'final'] as const).every((kind) => {
                const f = sv.screenshots.files.find((entry) => entry.kind === kind && entry.ok);
                if (f === undefined || !isCleanPngFilename(f.filename)) {
                  return false;
                }
                const expectedShot = expectedSmokeShotByKind.get(kind);
                return (
                  expectedShot === undefined ||
                  (f.filename === expectedShot.filename && f.actualBytes === expectedShot.bytes)
                );
              });
            if (
              !sv.screenshots.checked ||
              (effectiveSmokeScreenshotsDir !== null && !sv.screenshots.required) ||
              !hasAllThreeStagedKinds
            ) {
              bundleProvenanceErrors.push(
                'bundleArtifacts stagedVerification screenshots provenance mismatch for bundled screens/.',
              );
            }
          } else if (sv.screenshots.checked) {
            bundleProvenanceErrors.push(
              'bundleArtifacts stagedVerification screenshots unexpectedly checked when none were captured.',
            );
          }

          if (bundleProvenanceErrors.length === 0) {
            const summary = toCutBundleSummary(bundleReport);
            stage7PublishedBundleDir = canonicalBundleOut;
            return {
              ...currentReport,
              wallDurationMs: roundMs(performance.now() - wallStart),
              bundleOut: summary.outDir,
              bundle: summary,
            };
          }

          const rollbackErr = rollbackStage7BundleOnFailure();
          const rollbackSuffix =
            rollbackErr !== null ? ` (bundle rollback failed: ${rollbackErr})` : '';
          const combinedErrors = [...bundleProvenanceErrors, ...bundleReport.errors];
          const normalizedSummary = toCutBundleSummary(bundleReport, false, combinedErrors);
          const firstMismatch = combinedErrors[0] ?? 'bundleArtifacts provenance mismatch.';
          return persistFailedReportOnDisk(
            {
              ...currentReport,
              ok: false,
              wallDurationMs: roundMs(performance.now() - wallStart),
              bundleOut: effectiveBundleOut,
              bundle: normalizedSummary,
              failureReasons: [
                ...currentReport.failureReasons,
                `[bundle] FAIL (${combinedErrors.length} error(s)): ${firstMismatch}${rollbackSuffix}`,
              ],
            },
            'bundle',
          );
        }

        const rollbackErr = rollbackStage7BundleOnFailure();
        const rollbackSuffix =
          rollbackErr !== null ? ` (bundle rollback failed: ${rollbackErr})` : '';
        const failedSummary = toCutBundleSummary(bundleReport, false);
        const firstErr = bundleReport.errors[0] ?? 'Release bundling reported ok=false.';
        return persistFailedReportOnDisk(
          {
            ...currentReport,
            ok: false,
            wallDurationMs: roundMs(performance.now() - wallStart),
            bundleOut: effectiveBundleOut,
            bundle: failedSummary,
            failureReasons: [
              ...currentReport.failureReasons,
              `[bundle] FAIL (${bundleReport.errors.length} error(s)): ${firstErr}${rollbackSuffix}`,
            ],
          },
          'bundle',
        );
      } catch (err: unknown) {
        const rollbackErr = rollbackStage7BundleOnFailure();
        if (validatedSignal?.aborted) {
          throw err;
        }
        const rollbackSuffix =
          rollbackErr !== null ? ` (bundle rollback failed: ${rollbackErr})` : '';
        const msg = formatUnknownError(err);
        return persistFailedReportOnDisk(
          {
            ...currentReport,
            ok: false,
            wallDurationMs: roundMs(performance.now() - wallStart),
            bundleOut: effectiveBundleOut,
            bundle: null,
            failureReasons: [
              ...currentReport.failureReasons,
              `[bundle] FAIL: ${msg}${rollbackSuffix}`,
            ],
          },
          'bundle',
        );
      } finally {
        if (tempReceiptDir !== null) {
          try {
            fs.rmSync(tempReceiptDir, { recursive: true, force: true });
          } catch {
            // Best-effort cleanup of ephemeral bundle receipt directory.
          }
        }
      }
    }

    return currentReport;
    };

    const postStagesReport = runPostCutStages();

    if (summaryOutPreStage7Failed) {
      return postStagesReport;
    }

    if (
      effectiveSummaryOut === null ||
      canonicalSummaryOut === null ||
      resolvedSummaryOut === null
    ) {
      if (postStagesReport.ok && stage7PublishedBundleDir !== null) {
        cleanupStage7PriorBundleBackup();
      }
      return postStagesReport;
    }

    if (summaryOutConflictBlocked) {
      if (postStagesReport.ok && stage7PublishedBundleDir !== null) {
        cleanupStage7PriorBundleBackup();
      }
      return {
        ...postStagesReport,
        summaryOutPath: null,
      };
    }

    try {
      checkAborted();
      preflightSummaryOutLive(postStagesReport.bundle?.outDir ?? null);

      const markdownSummary = formatCutMarkdownReport(postStagesReport);
      checkAborted();
      writeCutSummaryAtomic(
        effectiveSummaryOut,
        path.dirname(canonicalSummaryOut),
        markdownSummary,
        resolvedRepoRoot,
      );
      if (postStagesReport.ok && stage7PublishedBundleDir !== null) {
        cleanupStage7PriorBundleBackup();
      }

      return {
        ...postStagesReport,
        wallDurationMs: roundMs(performance.now() - wallStart),
        summaryOutPath: effectiveSummaryOut,
      };
    } catch (err: unknown) {
      const rollbackErr = rollbackStage7BundleOnFailure();
      if (validatedSignal?.aborted) {
        throw err;
      }
      const msg = formatUnknownError(err);
      const rollbackSuffix =
        rollbackErr !== null ? ` (bundle rollback failed: ${rollbackErr})` : '';
      const failedSummaryReport: ReleaseCutReport = {
        ...postStagesReport,
        ok: false,
        wallDurationMs: roundMs(performance.now() - wallStart),
        summaryOutPath: null,
        ...(postStagesReport.bundle !== undefined ? { bundle: null } : {}),
        failureReasons: [
          ...postStagesReport.failureReasons,
          `[summary-out] FAIL: ${msg}${rollbackSuffix}`,
        ],
      };
      return persistFailedReportOnDisk(failedSummaryReport, 'summary-out');
    }
  };

  // Stage 0b: Optional pre-cut read-only environment & smoke readiness doctor (<100ms fail-fast)
  if (doctor) {
    const doctorLabel = `Pre-cut environment doctor (cleanGit=${String(requireCleanGit)}, checkSmoke=${String(smoke)})`;
    const doctorStart = performance.now();
    try {
      const runDoctorFn = runners.runDoctor ?? runReleaseDoctor;
      const rawDocReport: unknown = await runDoctorFn({
        repoRoot: resolvedRepoRoot,
        requireCleanGit,
        checkSmoke: smoke,
        smokePort,
        signal: validatedSignal,
      });
      const doctorDurationMs = roundMs(performance.now() - doctorStart);
      const doctorConsistencyErrors: string[] = [];
      let structurallyValidDoc = false;
      let docOkFlag = false;
      let docPassedStr = '0';
      let docWarnedStr = '0';
      let docSkippedStr = '0';
      let docReasons: string[] = [];

      if (!isPlainObject(rawDocReport)) {
        doctorConsistencyErrors.push('Release doctor returned a non-object report.');
      } else {
        try {
          const dOk = safeReadProp(rawDocReport, 'ok', 'doctor.ok');
          const dRepoRoot = safeReadProp(rawDocReport, 'repoRoot', 'doctor.repoRoot');
          const dNodeVersion = safeReadProp(rawDocReport, 'nodeVersion', 'doctor.nodeVersion');
          const dPlatform = safeReadProp(rawDocReport, 'platform', 'doctor.platform');
          const dReqClean = safeReadProp(rawDocReport, 'requireCleanGit', 'doctor.requireCleanGit');
          const dCheckSmoke = safeReadProp(rawDocReport, 'checkSmoke', 'doctor.checkSmoke');
          const dSmokePort = safeReadProp(rawDocReport, 'smokePort', 'doctor.smokePort');
          const dChromePath = safeReadProp(rawDocReport, 'chromePath', 'doctor.chromePath');
          const dWallMs = safeReadProp(rawDocReport, 'wallDurationMs', 'doctor.wallDurationMs');
          const dPassed = safeReadProp(rawDocReport, 'passedCount', 'doctor.passedCount');
          const dWarned = safeReadProp(rawDocReport, 'warnedCount', 'doctor.warnedCount');
          const dFailed = safeReadProp(rawDocReport, 'failedCount', 'doctor.failedCount');
          const dSkipped = safeReadProp(rawDocReport, 'skippedCount', 'doctor.skippedCount');
          const dChecks = safeReadProp(rawDocReport, 'checks', 'doctor.checks');
          const dFailures = safeReadProp(rawDocReport, 'failureReasons', 'doctor.failureReasons');
          const dWarnings = safeReadProp(rawDocReport, 'warnings', 'doctor.warnings');

          const validBasic =
            typeof dOk === 'boolean' &&
            typeof dRepoRoot === 'string' &&
            typeof dNodeVersion === 'string' &&
            typeof dPlatform === 'string' &&
            typeof dReqClean === 'boolean' &&
            typeof dCheckSmoke === 'boolean' &&
            (dSmokePort === null ||
              (typeof dSmokePort === 'number' &&
                Number.isSafeInteger(dSmokePort) &&
                dSmokePort >= 1024 &&
                dSmokePort <= 65535)) &&
            (dChromePath === null || typeof dChromePath === 'string') &&
            typeof dWallMs === 'number' &&
            Number.isFinite(dWallMs) &&
            typeof dPassed === 'number' &&
            Number.isSafeInteger(dPassed) &&
            dPassed >= 0 &&
            typeof dWarned === 'number' &&
            Number.isSafeInteger(dWarned) &&
            dWarned >= 0 &&
            typeof dFailed === 'number' &&
            Number.isSafeInteger(dFailed) &&
            dFailed >= 0 &&
            typeof dSkipped === 'number' &&
            Number.isSafeInteger(dSkipped) &&
            dSkipped >= 0;

          if (!validBasic) {
            doctorConsistencyErrors.push('Release doctor returned an invalid report object.');
          } else {
            const checkEntries = safeReadDenseArray(dChecks, 'doctor.checks');
            const failureEntries = safeReadDenseArray(dFailures, 'doctor.failureReasons');
            const warningEntries = safeReadDenseArray(dWarnings, 'doctor.warnings');
            const validDoctorCheckStatuses: ReadonlySet<string> = new Set([
              'passed',
              'warned',
              'failed',
              'skipped',
            ]);
            let checksValid = true;
            const clonedChecks: Array<{
              readonly id: string;
              readonly label: string;
              readonly status: 'passed' | 'warned' | 'failed' | 'skipped';
              readonly ok: boolean;
              readonly durationMs: number;
              readonly summary: string;
              readonly details: readonly string[];
              readonly remediation: readonly string[];
            }> = [];
            for (let ci = 0; ci < checkEntries.length; ci += 1) {
              const cItem = checkEntries[ci];
              if (!isPlainObject(cItem)) {
                checksValid = false;
                break;
              }
              const cId = safeReadProp(cItem, 'id', `doctor.checks[${ci}].id`);
              const cLabel = safeReadProp(cItem, 'label', `doctor.checks[${ci}].label`);
              const cStatus = safeReadProp(cItem, 'status', `doctor.checks[${ci}].status`);
              const cOk = safeReadProp(cItem, 'ok', `doctor.checks[${ci}].ok`);
              const cDur = safeReadProp(cItem, 'durationMs', `doctor.checks[${ci}].durationMs`);
              const cSummary = safeReadProp(cItem, 'summary', `doctor.checks[${ci}].summary`);
              if (
                typeof cId !== 'string' ||
                cId.length === 0 ||
                typeof cLabel !== 'string' ||
                typeof cStatus !== 'string' ||
                !validDoctorCheckStatuses.has(cStatus) ||
                typeof cOk !== 'boolean' ||
                typeof cDur !== 'number' ||
                !Number.isFinite(cDur) ||
                typeof cSummary !== 'string'
              ) {
                checksValid = false;
                break;
              }
              const cDetails = safeReadDenseArray(
                safeReadProp(cItem, 'details', `doctor.checks[${ci}].details`),
                `doctor.checks[${ci}].details`,
              ).map((d) => (typeof d === 'string' ? d : formatUntrustedValue(d)));
              const cRemediation = safeReadDenseArray(
                safeReadProp(cItem, 'remediation', `doctor.checks[${ci}].remediation`),
                `doctor.checks[${ci}].remediation`,
              ).map((r) => (typeof r === 'string' ? r : formatUntrustedValue(r)));
              clonedChecks.push({
                id: cId,
                label: cLabel,
                status: cStatus as 'passed' | 'warned' | 'failed' | 'skipped',
                ok: cOk,
                durationMs: cDur,
                summary: cSummary,
                details: cDetails,
                remediation: cRemediation,
              });
            }
            if (!checksValid) {
              doctorConsistencyErrors.push('Release doctor returned malformed checks[] entries.');
            } else {
              structurallyValidDoc = true;
              docOkFlag = dOk;
              docPassedStr = formatUntrustedValue(dPassed);
              docWarnedStr = formatUntrustedValue(dWarned);
              docSkippedStr = formatUntrustedValue(dSkipped);
              docReasons = failureEntries.map((r) =>
                typeof r === 'string' ? r : formatUntrustedValue(r),
              );
              const clonedWarnings = warningEntries.map((w) =>
                typeof w === 'string' ? w : formatUntrustedValue(w),
              );
              doctorReport = {
                ok: dOk,
                repoRoot: dRepoRoot,
                nodeVersion: dNodeVersion,
                platform: dPlatform as NodeJS.Platform,
                requireCleanGit: dReqClean,
                checkSmoke: dCheckSmoke,
                smokePort: dSmokePort,
                chromePath: dChromePath,
                wallDurationMs: dWallMs,
                passedCount: dPassed,
                warnedCount: dWarned,
                failedCount: dFailed,
                skippedCount: dSkipped,
                checks: clonedChecks as unknown as ReleaseDoctorReport['checks'],
                failureReasons: docReasons,
                warnings: clonedWarnings,
              };

              if (dOk) {
                if (dFailed !== 0) {
                  doctorConsistencyErrors.push(
                    `Release doctor reported ok=true with failedCount=${formatUntrustedValue(dFailed)}.`,
                  );
                }
                if (clonedChecks.length === 0) {
                  doctorConsistencyErrors.push(
                    'Release doctor reported ok=true with empty checks[].',
                  );
                } else {
                  let actualPassed = 0;
                  let actualWarned = 0;
                  let actualFailed = 0;
                  let actualSkipped = 0;
                  for (const chk of clonedChecks) {
                    if (chk.status === 'passed') {
                      actualPassed += 1;
                    } else if (chk.status === 'warned') {
                      actualWarned += 1;
                    } else if (chk.status === 'failed') {
                      actualFailed += 1;
                    } else if (chk.status === 'skipped') {
                      actualSkipped += 1;
                    }
                    if (!chk.ok || chk.status === 'failed') {
                      doctorConsistencyErrors.push(
                        `Release doctor reported ok=true but check "${chk.id}" has ok=${String(chk.ok)}, status="${chk.status}".`,
                      );
                    }
                  }
                  if (
                    dPassed !== actualPassed ||
                    dWarned !== actualWarned ||
                    dFailed !== actualFailed ||
                    dSkipped !== actualSkipped
                  ) {
                    doctorConsistencyErrors.push(
                      `Release doctor check count mismatch: reported (passed=${dPassed}, warned=${dWarned}, failed=${dFailed}, skipped=${dSkipped}) vs checks[] (passed=${actualPassed}, warned=${actualWarned}, failed=${actualFailed}, skipped=${actualSkipped}).`,
                    );
                  }
                }
                if (docReasons.length > 0) {
                  doctorConsistencyErrors.push(
                    'Release doctor reported ok=true with non-empty failureReasons.',
                  );
                }
                if (dReqClean !== requireCleanGit) {
                  doctorConsistencyErrors.push(
                    `Release doctor requireCleanGit mismatch: expected ${String(requireCleanGit)}, got ${formatUntrustedValue(dReqClean)}.`,
                  );
                }
                if (dCheckSmoke !== smoke) {
                  doctorConsistencyErrors.push(
                    `Release doctor checkSmoke mismatch: expected ${String(smoke)}, got ${formatUntrustedValue(dCheckSmoke)}.`,
                  );
                }
                const expectedDoctorSmokePort = smoke ? smokePort : null;
                if (dSmokePort !== expectedDoctorSmokePort) {
                  doctorConsistencyErrors.push(
                    `Release doctor smokePort mismatch: expected ${String(expectedDoctorSmokePort)}, got ${formatUntrustedValue(dSmokePort)}.`,
                  );
                }
                if (!pathsEqual(dRepoRoot, resolvedRepoRoot)) {
                  doctorConsistencyErrors.push(
                    `Release doctor repoRoot mismatch: expected "${resolvedRepoRoot}", got "${formatUntrustedValue(dRepoRoot)}".`,
                  );
                }
              }
            }
          }
        } catch (inspectErr: unknown) {
          doctorReport = null;
          doctorConsistencyErrors.push(
            `Release doctor returned a hostile/unreadable report: ${formatUnknownError(inspectErr)}`,
          );
        }
      }

      if (!structurallyValidDoc) {
        doctorReport = null;
      }

      if (structurallyValidDoc && docOkFlag && doctorConsistencyErrors.length === 0) {
        steps.push({
          id: 'doctor',
          label: doctorLabel,
          status: 'passed',
          ok: true,
          durationMs: doctorDurationMs,
          summary: `PASS (passed=${docPassedStr}, warned=${docWarnedStr}, skipped=${docSkippedStr})`,
          errors: [],
        });
      } else {
        const errs = [
          ...doctorConsistencyErrors,
          ...(docReasons.length > 0
            ? docReasons
            : doctorConsistencyErrors.length === 0
              ? ['Release doctor reported ok=false.']
              : []),
        ];
        steps.push({
          id: 'doctor',
          label: doctorLabel,
          status: 'failed',
          ok: false,
          durationMs: doctorDurationMs,
          summary: `FAIL (${errs.length} failure(s))`,
          errors: errs,
        });
        haltedByStage = 'doctor';
      }
    } catch (err: unknown) {
      if (validatedSignal?.aborted) {
        throw err;
      }
      const msg = formatUnknownError(err);
      steps.push({
        id: 'doctor',
        label: doctorLabel,
        status: 'failed',
        ok: false,
        durationMs: roundMs(performance.now() - doctorStart),
        summary: 'FAIL',
        errors: [msg],
      });
      haltedByStage = 'doctor';
    }
    checkAborted();
  }

  // Stage 1: Release preflight (typecheck, data validation, strict parity, reproducible build, 4 audits, tests)
  const preflightLabel = `Release preflight (mode=${mode}, workers=${testWorkers})`;
  if (haltedByStage !== null) {
    pushSkipped('preflight', preflightLabel, `fail-fast after ${haltedByStage} failure`);
  } else {
  const preflightStart = performance.now();
  try {
    const runPreflightFn = runners.runPreflight ?? runReleasePreflight;
    preflightReport = await runPreflightFn({
      mode,
      outDir: safeOutDir,
      repoRoot: resolvedRepoRoot,
      testWorkers,
      signal,
    });
    const preflightDurationMs = roundMs(performance.now() - preflightStart);
    const preflightConsistencyErrors: string[] = [];
    let verifiedPreflightSha: string | null = null;
    if (preflightReport.ok) {
      if (preflightReport.mode !== mode) {
        preflightConsistencyErrors.push(
          `Release preflight mode mismatch: expected "${mode}", got "${formatUntrustedValue(preflightReport.mode)}".`,
        );
      }
      if (preflightReport.failureReasons.length > 0) {
        preflightConsistencyErrors.push(
          `Release preflight reported ok=true with ${preflightReport.failureReasons.length} non-empty failureReasons.`,
        );
      }
      const bs = preflightReport.buildSummary;
      if (bs === null) {
        preflightConsistencyErrors.push(
          'Release preflight succeeded without reporting required buildSummary provenance.',
        );
      } else {
        if (!bs.ok) {
          preflightConsistencyErrors.push('Release preflight buildSummary reported ok=false.');
        }
        if (bs.reproducible !== true) {
          preflightConsistencyErrors.push(
            `Release preflight buildSummary reported reproducible=${formatUntrustedValue(bs.reproducible)}.`,
          );
        }
        if (bs.budgetsOk !== true) {
          preflightConsistencyErrors.push(
            `Release preflight buildSummary reported budgetsOk=${formatUntrustedValue(bs.budgetsOk)}.`,
          );
        }
        verifiedPreflightSha = nonEmptyString(bs.aggregateSha256);
        if (verifiedPreflightSha === null) {
          preflightConsistencyErrors.push(
            'Release preflight buildSummary omitted required aggregateSha256.',
          );
        } else if (!SHA256_HEX_RE.test(verifiedPreflightSha)) {
          preflightConsistencyErrors.push(
            'Release preflight buildSummary aggregateSha256 must be a 64-character lowercase hex string.',
          );
          verifiedPreflightSha = null;
        }
      }
    }
    if (preflightReport.ok && preflightConsistencyErrors.length === 0 && verifiedPreflightSha !== null) {
      steps.push({
        id: 'preflight',
        label: preflightLabel,
        status: 'passed',
        ok: true,
        durationMs: preflightDurationMs,
        summary: `PASS (${preflightReport.steps.length}/${preflightReport.steps.length} checks, sha=${verifiedPreflightSha.slice(0, 12)})`,
        errors: [],
      });
    } else {
      const errs = [
        ...preflightConsistencyErrors,
        ...(preflightReport.failureReasons.length > 0
          ? preflightReport.failureReasons
          : preflightConsistencyErrors.length === 0
            ? ['Release preflight reported ok=false.']
            : []),
      ];
      steps.push({
        id: 'preflight',
        label: preflightLabel,
        status: 'failed',
        ok: false,
        durationMs: preflightDurationMs,
        summary: `FAIL (${errs.length} failure(s))`,
        errors: errs,
      });
      haltedByStage = 'preflight';
    }
  } catch (err: unknown) {
    if (signal?.aborted) {
      throw err;
    }
    const msg = formatUnknownError(err);
    steps.push({
      id: 'preflight',
      label: preflightLabel,
      status: 'failed',
      ok: false,
      durationMs: roundMs(performance.now() - preflightStart),
      summary: 'FAIL',
      errors: [msg],
    });
    haltedByStage = 'preflight';
  }
  }
  checkAborted();

  // Stage 2: Deterministic offline archive packaging
  const packLabel = 'Deterministic release archive pack (.tar.gz + .sha256)';
  if (haltedByStage !== null) {
    pushSkipped('pack', packLabel, `fail-fast after ${haltedByStage} failure`);
  } else {
    const packStart = performance.now();
    try {
      // Prevent self-clobbering --diff-base and unsafe archive targets when packing into --release-dir
      if (effectiveOutFile === null && effectiveReleaseDir !== null) {
        const expectedArchivePath = deriveExpectedArchivePathFromDistManifest(
          safeOutDir,
          effectiveReleaseDir,
        );
        if (expectedArchivePath !== null) {
          const expectedShaPath = `${expectedArchivePath}.sha256`;
          const preCheckArchiveCandidates: string[] = [expectedArchivePath, expectedShaPath];
          try {
            preCheckArchiveCandidates.push(
              resolveCanonicalThroughExistingAncestor(expectedArchivePath),
            );
          } catch {
            // Keep raw expectedArchivePath candidate even if canonical resolution fails (e.g. symlink ancestor).
          }
          try {
            preCheckArchiveCandidates.push(
              resolveCanonicalThroughExistingAncestor(expectedShaPath),
            );
          } catch {
            // Keep raw expectedShaPath candidate even if canonical resolution fails.
          }
          if (
            effectiveReportOut !== null &&
            canonicalReportOut !== null &&
            anyPathsOverlap(preCheckArchiveCandidates, [effectiveReportOut, canonicalReportOut])
          ) {
            reportOutConflictBlocked = true;
          }
          if (
            resolvedSummaryOut !== null &&
            effectiveSummaryOut !== null &&
            canonicalSummaryOut !== null &&
            anyPathsOverlap(preCheckArchiveCandidates, [
              resolvedSummaryOut,
              effectiveSummaryOut,
              canonicalSummaryOut,
            ])
          ) {
            summaryOutConflictBlocked = true;
          }

          assertSafeArchiveTargetFile(expectedArchivePath, 'expected archive output');
          assertSafeArchiveTargetFile(
            expectedShaPath,
            'expected archive checksum sidecar',
          );
          const canonicalExpectedArchive =
            resolveCanonicalThroughExistingAncestor(expectedArchivePath);
          const canonicalExpectedSha = resolveCanonicalThroughExistingAncestor(
            expectedShaPath,
          );
          const expectedArchiveCandidates = [
            expectedArchivePath,
            expectedShaPath,
            canonicalExpectedArchive,
            canonicalExpectedSha,
          ];
          if (
            effectiveReportOut !== null &&
            canonicalReportOut !== null &&
            anyPathsOverlap(expectedArchiveCandidates, [effectiveReportOut, canonicalReportOut])
          ) {
            reportOutConflictBlocked = true;
          }
          if (
            resolvedSummaryOut !== null &&
            effectiveSummaryOut !== null &&
            canonicalSummaryOut !== null &&
            anyPathsOverlap(expectedArchiveCandidates, [
              resolvedSummaryOut,
              effectiveSummaryOut,
              canonicalSummaryOut,
            ])
          ) {
            summaryOutConflictBlocked = true;
          }
          if (
            pathsOverlap(canonicalOutDir, canonicalExpectedArchive) ||
            pathsOverlap(canonicalOutDir, canonicalExpectedSha)
          ) {
            throw new Error(
              `Refusing expected archive output "${expectedArchivePath}" overlapping --out-dir "${safeOutDir}".`,
            );
          }
          if (resolvedDiffBase !== null) {
            const stage2DiffBase = resolveCanonicalThroughExistingAncestor(resolvedDiffBase);
            if (
              pathsOverlap(stage2DiffBase, canonicalExpectedArchive) ||
              pathsOverlap(stage2DiffBase, canonicalExpectedSha)
            ) {
              throw new Error(
                `Refusing to overwrite --diff-base "${resolvedDiffBase}" with newly packed archive "${expectedArchivePath}". Specify a different --out or --release-dir, or copy the baseline archive first.`,
              );
            }
          }
          if (reportOutConflictBlocked && effectiveReportOut !== null) {
            throw new Error(
              `Refusing expected archive output "${expectedArchivePath}" overlapping release report --report-out "${effectiveReportOut}".`,
            );
          }
          if (summaryOutConflictBlocked && effectiveSummaryOut !== null) {
            throw new Error(
              `Refusing expected archive output "${expectedArchivePath}" overlapping release summary --summary-out "${effectiveSummaryOut}".`,
            );
          }
          if (
            effectiveSmokeScreenshotsDir !== null &&
            canonicalSmokeScreenshotsDir !== null &&
            (pathsOverlap(canonicalExpectedArchive, canonicalSmokeScreenshotsDir) ||
              pathsOverlap(canonicalExpectedSha, canonicalSmokeScreenshotsDir))
          ) {
            throw new Error(
              `Refusing expected archive output "${expectedArchivePath}" overlapping --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}".`,
            );
          }
          if (
            effectiveBundleOut !== null &&
            canonicalBundleOut !== null &&
            (pathsOverlap(canonicalExpectedArchive, canonicalBundleOut) ||
              pathsOverlap(canonicalExpectedSha, canonicalBundleOut))
          ) {
            throw new Error(
              `Refusing expected archive output "${expectedArchivePath}" overlapping --bundle-out "${effectiveBundleOut}".`,
            );
          }
        }
      }

      const preflightAggSha = nonEmptyString(preflightReport?.buildSummary?.aggregateSha256);
      if (preflightAggSha === null) {
        throw new Error(
          'Cannot pack release archive: preflight buildSummary.aggregateSha256 provenance is missing.',
        );
      }

      const packArchiveFn = runners.packArchive ?? packReleaseArchive;
      packReport = packArchiveFn({
        distDir: safeOutDir,
        outDir: effectiveReleaseDir,
        outFile: effectiveOutFile,
        expectedAggregateSha256: preflightAggSha,
        repoRoot: resolvedRepoRoot,
      });
      const packDurationMs = roundMs(performance.now() - packStart);
      if (packReport.ok) {
        if (packReport.aggregateSha256 !== preflightAggSha) {
          const mismatchErr = `Packed build aggregateSha256 mismatch vs preflight: preflight=${preflightAggSha}, packed=${String(packReport.aggregateSha256)}.`;
          steps.push({
            id: 'pack',
            label: packLabel,
            status: 'failed',
            ok: false,
            durationMs: packDurationMs,
            summary: 'FAIL (1 error(s))',
            errors: [mismatchErr],
          });
          haltedByStage = 'pack';
        } else {
          packStepPassed = true;
          steps.push({
            id: 'pack',
            label: packLabel,
            status: 'passed',
            ok: true,
            durationMs: packDurationMs,
            summary: `PASS (${path.basename(packReport.archivePath)}, ${packReport.archiveBytes} B, ${packReport.fileCount} files, sha=${packReport.archiveSha256.slice(0, 12)})`,
            errors: [],
          });
        }
      } else {
        const errs =
          packReport.errors.length > 0 ? packReport.errors : ['Release archive packing reported ok=false.'];
        steps.push({
          id: 'pack',
          label: packLabel,
          status: 'failed',
          ok: false,
          durationMs: packDurationMs,
          summary: `FAIL (${errs.length} error(s))`,
          errors: errs,
        });
        haltedByStage = 'pack';
      }
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw err;
      }
      const msg = formatUnknownError(err);
      steps.push({
        id: 'pack',
        label: packLabel,
        status: 'failed',
        ok: false,
        durationMs: roundMs(performance.now() - packStart),
        summary: 'FAIL',
        errors: [msg],
      });
      haltedByStage = 'pack';
    }
  }
  checkAborted();

  // Stage 3: Independent on-disk archive + checksum verification (+ optional single-pass --max-budget-pct ceiling)
  const verifyLabel = 'Offline archive & SHA-256 verification';
  if (haltedByStage !== null || packReport === null) {
    pushSkipped('verify-archive', verifyLabel, `fail-fast after ${haltedByStage ?? 'pack'} failure`);
  } else {
    const verifyStart = performance.now();
    try {
      let verifiedManifestObj: BuildManifest | null = null;
      if (runners.verifyArchive !== undefined) {
        verifyReport = runners.verifyArchive({
          archivePath: packReport.archivePath,
          sha256FilePath: packReport.sha256FilePath,
        });
      } else {
        const archiveRes = verifyAndReadReleaseArchive({
          archivePath: packReport.archivePath,
          sha256FilePath: packReport.sha256FilePath,
        });
        verifyReport = archiveRes.report;
        stage3VerifiedManifest = archiveRes.verifiedManifest;
        verifiedManifestObj = archiveRes.verifiedManifest?.manifest ?? null;
      }
      const verifyDurationMs = roundMs(performance.now() - verifyStart);
      const consistencyErrors: string[] = [...verifyReport.errors];
      if (verifyReport.ok) {
        if (verifyReport.archiveSha256 !== packReport.archiveSha256) {
          consistencyErrors.push(
            `Verified archive SHA-256 mismatch: packed=${packReport.archiveSha256}, verified=${verifyReport.archiveSha256}.`,
          );
        }
        if (verifyReport.archiveBytes !== packReport.archiveBytes) {
          consistencyErrors.push(
            `Verified archive byte length mismatch: packed=${packReport.archiveBytes}, verified=${verifyReport.archiveBytes}.`,
          );
        }
        if (verifyReport.fileCount !== packReport.fileCount) {
          consistencyErrors.push(
            `Verified archive file count mismatch: packed=${packReport.fileCount}, verified=${verifyReport.fileCount}.`,
          );
        }
        if (verifyReport.aggregateSha256 !== packReport.aggregateSha256) {
          consistencyErrors.push(
            `Verified build aggregateSha256 mismatch: packed=${packReport.aggregateSha256}, verified=${String(verifyReport.aggregateSha256)}.`,
          );
        }
        if (!verifyReport.budgetsOk) {
          consistencyErrors.push('Verified archive reported budgetsOk=false.');
        }
      }

      if (maxBudgetPct !== null && verifyReport.ok && consistencyErrors.length === 0) {
        if (verifiedManifestObj === null && runners.verifyArchive !== undefined) {
          const fallbackManifestPath = path.join(safeOutDir, BUILD_MANIFEST_FILENAME);
          const manifestAncestor = findForbiddenSymlinkAncestor(fallbackManifestPath);
          if (manifestAncestor.kind === 'ok') {
            const manifestRead = readRegularFileSafeBounded({
              filePath: fallbackManifestPath,
              maxBytes: 10 * 1024 * 1024,
              minBytes: 1,
              label: 'build-manifest.json',
            });
            if (manifestRead.ok) {
              const rawExpectedManifestSha: unknown =
                preflightReport?.buildSummary?.manifestSha256;
              const manifestBytesSha = crypto
                .createHash('sha256')
                .update(manifestRead.buffer)
                .digest('hex');
              const manifestShaOk =
                typeof rawExpectedManifestSha === 'string' &&
                SHA256_HEX_RE.test(rawExpectedManifestSha) &&
                manifestBytesSha === rawExpectedManifestSha;
              if (manifestShaOk) {
                try {
                  const parsedManifest: unknown = JSON.parse(
                    STRICT_UTF8_DECODER.decode(manifestRead.buffer),
                  );
                  const validated = validateBuildManifest(parsedManifest, fallbackManifestPath);
                  if (
                    validated.aggregateSha256 === packReport.aggregateSha256 &&
                    validated.packageName === packReport.packageName &&
                    validated.packageVersion === packReport.packageVersion &&
                    validated.files.length + 1 === packReport.fileCount &&
                    evaluateBuildBudgets(validated).ok
                  ) {
                    verifiedManifestObj = validated;
                  }
                } catch {
                  verifiedManifestObj = null;
                }
              }
            }
          }
        }
        if (verifiedManifestObj === null) {
          consistencyErrors.push(
            `Cannot evaluate --max-budget-pct (${maxBudgetPct}%): verified archive manifest is unavailable.`,
          );
        } else {
          budgetCeilingEval = evaluateBudgetUtilizationCeiling(verifiedManifestObj, maxBudgetPct);
          if (!budgetCeilingEval.ok) {
            for (const v of budgetCeilingEval.violations) {
              consistencyErrors.push(v.message);
            }
          }
        }
      }

      const verifyOk = verifyReport.ok && consistencyErrors.length === 0;
      if (verifyOk) {
        const ceilingSuffix =
          budgetCeilingEval !== null
            ? `, ceiling<=${budgetCeilingEval.maxBudgetPct}% (peak=${formatCutBudgetPeakPct(budgetCeilingEval.peakUtilizationPct)})`
            : '';
        steps.push({
          id: 'verify-archive',
          label: verifyLabel,
          status: 'passed',
          ok: true,
          durationMs: verifyDurationMs,
          summary: `PASS (${verifyReport.fileCount} files, budgets=PASS${ceilingSuffix}, sha=${verifyReport.archiveSha256.slice(0, 12)})`,
          errors: [],
        });
      } else {
        const errs =
          consistencyErrors.length > 0 ? consistencyErrors : ['Archive verification reported ok=false.'];
        steps.push({
          id: 'verify-archive',
          label: verifyLabel,
          status: 'failed',
          ok: false,
          durationMs: verifyDurationMs,
          summary: `FAIL (${errs.length} error(s))`,
          errors: errs,
        });
        haltedByStage = 'verify-archive';
      }
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw err;
      }
      const msg = formatUnknownError(err);
      steps.push({
        id: 'verify-archive',
        label: verifyLabel,
        status: 'failed',
        ok: false,
        durationMs: roundMs(performance.now() - verifyStart),
        summary: 'FAIL',
        errors: [msg],
      });
      haltedByStage = 'verify-archive';
    }
  }
  checkAborted();

  // Stage 4: Optional cross-version size & budget diff against packed archive
  const diffLabel = 'Cross-version release size & budget diff';
  if (resolvedDiffBase === null) {
    pushSkipped('diff', diffLabel, '--diff-base not provided');
  } else if (haltedByStage !== null || packReport === null) {
    pushSkipped('diff', diffLabel, `fail-fast after ${haltedByStage ?? 'verify-archive'} failure`);
  } else {
    const diffStart = performance.now();
    try {
      const runDiffFn = runners.runDiff ?? runReleaseDiff;
      const preVerifiedHeadArchive =
        runners.runDiff === undefined &&
        verifyReport !== null &&
        verifyReport.ok &&
        stage3VerifiedManifest !== null
          ? {
              archiveSha256: verifyReport.archiveSha256,
              verifiedManifest: stage3VerifiedManifest,
            }
          : undefined;
      diffReport = runDiffFn(
        {
          basePath: resolvedDiffBase,
          headPath: packReport.archivePath,
          failOnBudget,
          maxJsRawDeltaKb,
          maxJsGzipDeltaKb,
          ...(preVerifiedHeadArchive !== undefined ? { preVerifiedHeadArchive } : {}),
        },
        resolvedRepoRoot,
      );
      const diffDurationMs = roundMs(performance.now() - diffStart);
      const jsRawDeltaStr = formatSignedKb(diffReport.totalsDiff.jsRawBytes.deltaDecimalKb);
      const jsGzipDeltaStr = formatSignedKb(diffReport.totalsDiff.jsGzipBytes.deltaDecimalKb);
      const diffConsistencyErrors: string[] = [];
      if (diffReport.head.aggregateSha256 !== packReport.aggregateSha256) {
        diffConsistencyErrors.push(
          `Diff head aggregateSha256 mismatch vs packed archive: packed=${packReport.aggregateSha256}, diffHead=${diffReport.head.aggregateSha256}.`,
        );
      }
      if (diffReport.ok && diffConsistencyErrors.length === 0) {
        steps.push({
          id: 'diff',
          label: diffLabel,
          status: 'passed',
          ok: true,
          durationMs: diffDurationMs,
          summary: `PASS (jsRaw=${jsRawDeltaStr}, jsGzip=${jsGzipDeltaStr}, gates=${diffReport.gates.checks.length})`,
          errors: [],
        });
      } else {
        const errs = [
          ...diffConsistencyErrors,
          ...(diffReport.gates.failures.length > 0
            ? diffReport.gates.failures
            : diffConsistencyErrors.length === 0
              ? ['Release diff gate evaluation reported ok=false.']
              : []),
        ];
        steps.push({
          id: 'diff',
          label: diffLabel,
          status: 'failed',
          ok: false,
          durationMs: diffDurationMs,
          summary: `FAIL (${errs.length} failure(s), jsRaw=${jsRawDeltaStr}, jsGzip=${jsGzipDeltaStr})`,
          errors: errs,
        });
        haltedByStage = 'diff';
      }
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw err;
      }
      const msg = formatUnknownError(err);
      steps.push({
        id: 'diff',
        label: diffLabel,
        status: 'failed',
        ok: false,
        durationMs: roundMs(performance.now() - diffStart),
        summary: 'FAIL',
        errors: [msg],
      });
      haltedByStage = 'diff';
    }
  }
  checkAborted();

  // Stage 5: Optional live browser preview smoke against packed archive (lazy-loaded only when --smoke is set)
  const smokeLabel = `Live browser archive preview smoke (port=${smokePort}, floors=${smokeFloors})`;
  if (!smoke) {
    pushSkipped('smoke', smokeLabel, '--smoke not enabled');
  } else if (haltedByStage !== null || packReport === null) {
    pushSkipped('smoke', smokeLabel, `fail-fast after ${haltedByStage ?? 'pack'} failure`);
  } else {
    const smokeStart = performance.now();
    try {
      if (
        rawSmokeScreenshotsDir !== null &&
        effectiveSmokeScreenshotsDir !== null &&
        canonicalSmokeScreenshotsDir !== null
      ) {
        const liveCanonicalShotsDir = assertSafeSmokeScreenshotsDir(
          rawSmokeScreenshotsDir as string,
          resolvedRepoRoot,
        );
        if (!pathsEqual(liveCanonicalShotsDir, canonicalSmokeScreenshotsDir)) {
          throw new Error(
            `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}": canonical target changed during cut.`,
          );
        }
        const packedArchivePath = nonEmptyString(packReport.archivePath);
        const packedShaPath = nonEmptyString(packReport.sha256FilePath);
        if (
          packedArchivePath !== null &&
          pathsOverlap(
            resolveCanonicalThroughExistingAncestor(packedArchivePath),
            liveCanonicalShotsDir,
          )
        ) {
          throw new Error(
            `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}" overlapping packed archive "${packedArchivePath}".`,
          );
        }
        if (
          packedShaPath !== null &&
          pathsOverlap(
            resolveCanonicalThroughExistingAncestor(packedShaPath),
            liveCanonicalShotsDir,
          )
        ) {
          throw new Error(
            `Refusing --smoke-screenshots-dir "${effectiveSmokeScreenshotsDir}" overlapping packed checksum "${packedShaPath}".`,
          );
        }
      }
      const smokeRunner =
        runners.runSmoke ?? (await import('./preview-smoke')).runPreviewSmoke;
      smokeReport = await smokeRunner({
        repoRoot: resolvedRepoRoot,
        archivePath: packReport.archivePath,
        sha256FilePath: packReport.sha256FilePath,
        port: smokePort,
        seed: smokeSeed,
        floors: smokeFloors,
        subpath: smokeSubpath,
        screenshotsDir: effectiveSmokeScreenshotsDir,
        skipDevParity,
        signal,
      });
      const smokeDurationMs = roundMs(performance.now() - smokeStart);
      const smokeProvenanceErrors: string[] = [];
      if (smokeReport.ok) {
        if (smokeReport.archive === undefined || smokeReport.archive === null) {
          smokeProvenanceErrors.push(
            'Preview smoke succeeded without reporting verified archive provenance metadata.',
          );
        } else {
          if (smokeReport.archive.archiveSha256 !== packReport.archiveSha256) {
            smokeProvenanceErrors.push(
              `Smoke archive SHA-256 mismatch vs packed archive: packed=${packReport.archiveSha256}, smoked=${smokeReport.archive.archiveSha256}.`,
            );
          }
          if (smokeReport.archive.aggregateSha256 !== packReport.aggregateSha256) {
            smokeProvenanceErrors.push(
              `Smoke archive aggregateSha256 mismatch vs packed archive: packed=${String(packReport.aggregateSha256)}, smoked=${String(smokeReport.archive.aggregateSha256)}.`,
            );
          }
        }
        if (effectiveSmokeScreenshotsDir !== null && canonicalSmokeScreenshotsDir !== null) {
          const shots = smokeReport.rootPreview.screenshots;
          if (shots === null) {
            smokeProvenanceErrors.push(
              'Preview smoke succeeded without reporting required rootPreview.screenshots metadata.',
            );
          } else if (!shots.passed) {
            smokeProvenanceErrors.push(
              'Preview smoke succeeded despite rootPreview.screenshots reporting passed=false.',
            );
          } else {
            const reportedShotsDir = nonEmptyString(shots.outputDir);
            if (reportedShotsDir === null) {
              smokeProvenanceErrors.push(
                'Preview smoke screenshots outputDir mismatch: reported empty outputDir.',
              );
            } else {
              try {
                const canonicalReportedDir =
                  resolveCanonicalThroughExistingAncestor(reportedShotsDir);
                if (!pathsEqual(canonicalReportedDir, canonicalSmokeScreenshotsDir)) {
                  smokeProvenanceErrors.push(
                    `Preview smoke screenshots outputDir mismatch: expected="${canonicalSmokeScreenshotsDir}", reported="${reportedShotsDir}".`,
                  );
                }
              } catch (err: unknown) {
                const msg = formatUnknownError(err);
                smokeProvenanceErrors.push(
                  `Preview smoke screenshots outputDir mismatch: unable to resolve "${reportedShotsDir}" (${msg}).`,
                );
              }
            }
            const requiredKinds: readonly ('explore' | 'battle' | 'final')[] = [
              'explore',
              'battle',
              'final',
            ];
            const validKindSet: ReadonlySet<string> = new Set(requiredKinds);
            const seenKinds = new Set<string>();
            const seenFilenamesLower = new Set<string>();
            for (const file of shots.files) {
              const kindStr = formatUntrustedValue(file.kind);
              if (typeof file.kind !== 'string' || !validKindSet.has(file.kind)) {
                smokeProvenanceErrors.push(
                  `Preview smoke screenshot has invalid kind "${kindStr}" (expected "explore", "battle", or "final").`,
                );
              } else if (seenKinds.has(file.kind)) {
                smokeProvenanceErrors.push(
                  `Preview smoke screenshots contains duplicate canonical kind "${file.kind}".`,
                );
              } else {
                seenKinds.add(file.kind);
              }
              if (!Number.isSafeInteger(file.bytes) || file.bytes <= 0) {
                smokeProvenanceErrors.push(
                  `Preview smoke screenshot "${kindStr}" reported invalid byte size (${formatUntrustedValue(file.bytes)}).`,
                );
              }
              const reportedFilename = nonEmptyString(file.filename);
              if (reportedFilename === null || !isCleanPngFilename(reportedFilename)) {
                smokeProvenanceErrors.push(
                  `Preview smoke screenshot "${kindStr}" has invalid filename "${formatUntrustedValue(file.filename)}" (must be a clean ".png" basename).`,
                );
              } else {
                const lowerName = reportedFilename.toLowerCase();
                if (seenFilenamesLower.has(lowerName)) {
                  smokeProvenanceErrors.push(
                    `Preview smoke screenshots contains duplicate filename "${reportedFilename}".`,
                  );
                } else {
                  seenFilenamesLower.add(lowerName);
                }
              }
              const reportedFilePath = nonEmptyString(file.filePath);
              if (reportedFilePath === null) {
                smokeProvenanceErrors.push(
                  `Preview smoke screenshot "${kindStr}" escapes --smoke-screenshots-dir (empty filePath).`,
                );
              } else {
                try {
                  const canonicalFilePath =
                    resolveCanonicalThroughExistingAncestor(reportedFilePath);
                  if (!isStrictSubpath(canonicalSmokeScreenshotsDir, canonicalFilePath)) {
                    smokeProvenanceErrors.push(
                      `Preview smoke screenshot "${kindStr}" path "${reportedFilePath}" escapes --smoke-screenshots-dir "${canonicalSmokeScreenshotsDir}".`,
                    );
                  } else if (
                    !pathsEqual(path.dirname(canonicalFilePath), canonicalSmokeScreenshotsDir)
                  ) {
                    smokeProvenanceErrors.push(
                      `Preview smoke screenshot "${kindStr}" path "${reportedFilePath}" must be a direct child of --smoke-screenshots-dir "${canonicalSmokeScreenshotsDir}".`,
                    );
                  }
                } catch (err: unknown) {
                  const msg = formatUnknownError(err);
                  smokeProvenanceErrors.push(
                    `Preview smoke screenshot "${kindStr}" path "${reportedFilePath}" escapes --smoke-screenshots-dir (${msg}).`,
                  );
                }
                if (
                  reportedFilename !== null &&
                  path.basename(reportedFilePath) !== reportedFilename
                ) {
                  smokeProvenanceErrors.push(
                    `Preview smoke screenshot "${kindStr}" filename "${reportedFilename}" does not match filePath basename "${path.basename(reportedFilePath)}".`,
                  );
                }
                let directStat: fs.Stats | null = null;
                try {
                  directStat = fs.lstatSync(reportedFilePath);
                } catch (statErr: unknown) {
                  const code = (statErr as NodeJS.ErrnoException).code;
                  if (code !== 'ENOENT') {
                    smokeProvenanceErrors.push(
                      `Preview smoke screenshot "${kindStr}" path "${reportedFilePath}" cannot be inspected (${formatUnknownError(statErr)}).`,
                    );
                  }
                }
                if (directStat !== null && (directStat.isSymbolicLink() || !directStat.isFile())) {
                  smokeProvenanceErrors.push(
                    `Preview smoke screenshot "${kindStr}" path "${reportedFilePath}" must be a regular non-symlink file.`,
                  );
                }
              }
            }
            for (const reqKind of requiredKinds) {
              if (!seenKinds.has(reqKind)) {
                smokeProvenanceErrors.push(
                  `Preview smoke screenshots missing required canonical screenshot "${reqKind}".`,
                );
              }
            }
            if (shots.files.length !== requiredKinds.length) {
              smokeProvenanceErrors.push(
                `Preview smoke screenshots must declare exactly ${requiredKinds.length} canonical files (got ${shots.files.length}).`,
              );
            }
          }
        } else if (
          smokeReport.rootPreview.screenshots !== null &&
          !smokeReport.rootPreview.screenshots.passed
        ) {
          smokeProvenanceErrors.push(
            'Preview smoke succeeded despite rootPreview.screenshots reporting passed=false.',
          );
        }
      }
      if (smokeReport.ok && smokeProvenanceErrors.length === 0) {
        const devLabel = smokeReport.devParitySkipped
          ? 'SKIPPED'
          : smokeReport.devParity?.ok
            ? 'PASS'
            : 'FAIL';
        const shotSuffix =
          smokeReport.rootPreview.screenshots !== null
            ? `, screenshots=${smokeReport.rootPreview.screenshots.files.length}`
            : '';
        steps.push({
          id: 'smoke',
          label: smokeLabel,
          status: 'passed',
          ok: true,
          durationMs: smokeDurationMs,
          summary: `PASS (archive=PASS, root=PASS, subpath=PASS, devParity=${devLabel}${shotSuffix})`,
          errors: [],
        });
      } else {
        const errs = [
          ...smokeProvenanceErrors,
          ...(smokeReport.failureReasons.length > 0
            ? smokeReport.failureReasons
            : smokeProvenanceErrors.length === 0
              ? ['Preview smoke reported ok=false.']
              : []),
        ];
        steps.push({
          id: 'smoke',
          label: smokeLabel,
          status: 'failed',
          ok: false,
          durationMs: smokeDurationMs,
          summary: `FAIL (${errs.length} failure(s))`,
          errors: errs,
        });
        haltedByStage = 'smoke';
      }
    } catch (err: unknown) {
      if (signal?.aborted) {
        throw err;
      }
      const msg = formatUnknownError(err);
      steps.push({
        id: 'smoke',
        label: smokeLabel,
        status: 'failed',
        ok: false,
        durationMs: roundMs(performance.now() - smokeStart),
        summary: 'FAIL',
        errors: [msg],
      });
      haltedByStage = 'smoke';
    }
  }

  return finalizeReport();
}

export function formatCutUsage(): string {
  return [
    'Usage: node --import ./tools/balance/ts-loader.mjs tools/release/cut.ts [options]',
    '',
    'End-to-end release pipeline (fail-fast):',
    '  0. doctor          (Optional, --doctor) Fast <100ms read-only environment & smoke readiness check',
    '  1. preflight       Run release preflight gates (typecheck, data, parity, reproducible build, audits, tests)',
    '  2. pack            Pack deterministic offline .tar.gz archive + .sha256 checksum',
    '  3. verify-archive  Verify on-disk archive checksum, USTAR/gzip headers, manifest, budgets & --max-budget-pct',
    '  4. diff            (Optional) Compare baseline vs packed release archive & check delta gates',
    '  5. smoke           (Optional) Run headless Chrome preview/subpath/dev smoke on verified build',
    '',
    'Preflight & Output Options:',
    '  --doctor                         Run read-only doctor:release before preflight (fail-fast <100ms)',
    '  --require-clean-git              Fail doctor stage when git worktree is dirty (requires --doctor)',
    '  --max-budget-pct <0..100>        Fail Stage 3 if any JS/CSS total or chunk exceeds <pct>% of its budget',
    '  --fast                           Use fast release & guardrail test tier in preflight',
    '  --full                           Use full Vitest suite in preflight (default)',
    '  --test-workers <1|2>             Vitest worker cap for preflight (default: 2; max 2)',
    '  --out-dir <path>                 Build output directory (default: <repoRoot>/dist)',
    '  --release-dir <path>             Archive output directory (default: <repoRoot>/.vite/release)',
    '  --out <file.tar.gz>              Explicit output .tar.gz path (mutually exclusive with --release-dir)',
    '  --report-out <file.json>         Atomically write persistent ReleaseCutReport JSON receipt (PASS or FAIL)',
    '  --summary-out <file.md>          Atomically write GFM Markdown release cut summary (PASS or FAIL)',
    '  --verify-receipt                 Re-verify the written receipt & bundle offline via verify:receipt (requires --report-out)',
    '  --bundle-out <dir>               Atomically stage a self-contained handoff bundle via bundle:release on PASS',
    '  --bundle-force                   Atomically replace an existing non-symlink --bundle-out directory (requires --bundle-out)',
    '',
    'Diff Options (all gate flags require --diff-base):',
    '  --diff-base <path>               Baseline release input (build-manifest.json, dist dir, .tar.gz, or handoff bundle dir)',
    '  --fail-on-budget                 Assert head build size budget gate inside diff report (requires --diff-base)',
    '  --max-js-raw-delta-kb <kB>       Fail if total JS raw delta exceeds <kB> (finite >= 0; requires --diff-base)',
    '  --max-js-gzip-delta-kb <kB>      Fail if total JS gzip9 delta exceeds <kB> (finite >= 0; requires --diff-base)',
    '',
    'Live Preview Smoke Options (sub-flags require --smoke):',
    '  --smoke                          Run live preview smoke against the packed .tar.gz archive (--archive mode)',
    `  --smoke-port <1024..65535>       Loopback port for preview smoke (default: ${DEFAULT_CUT_SMOKE_PORT})`,
    `  --smoke-seed <int>=0             Deterministic run seed for preview smoke (default: ${DEFAULT_CUT_SMOKE_SEED})`,
    `  --smoke-floors <1..5>            Dungeon floors for preview smoke (default: ${DEFAULT_CUT_SMOKE_FLOORS})`,
    `  --smoke-subpath </.../>          Subpath prefix for preview smoke (default: ${DEFAULT_CUT_SMOKE_SUBPATH})`,
    '  --smoke-screenshots-dir <path>   Output dir for 3 canonical archive smoke PNGs (requires --smoke)',
    '  --skip-dev-parity                Skip vite dev parity & destroy check inside smoke stage',
    '',
    'Common Options:',
    '  --json                           Emit machine-readable ReleaseCutReport JSON to stdout',
    '  -h, --help                       Show this help message',
  ].join('\n');
}

const VALUE_TAKING_CUT_FLAGS: ReadonlySet<string> = new Set([
  '--max-budget-pct',
  '--out-dir',
  '--release-dir',
  '--out',
  '--report-out',
  '--summary-out',
  '--bundle-out',
  '--test-workers',
  '--diff-base',
  '--max-js-raw-delta-kb',
  '--max-js-gzip-delta-kb',
  '--smoke-port',
  '--smoke-seed',
  '--smoke-floors',
  '--smoke-subpath',
  '--smoke-screenshots-dir',
]);

function assertCutReportPlainObject(
  value: unknown,
  label: string,
): Readonly<Record<string, unknown>> {
  if (!isPlainObject(value)) {
    throw new Error(
      `Invalid release cut report.${label} "${formatUntrustedValue(value)}" (expected plain object).`,
    );
  }
  return value;
}

function assertCutReportDenseArray(value: unknown, label: string): readonly unknown[] {
  return safeReadDenseArray(value, `release cut report.${label}`);
}

function formatCutFiniteFixed(value: unknown, digits: number): string {
  return formatFiniteFixedNoNegZero(value, digits);
}

function formatCutBudgetPeakPct(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  const normalized = normalizeZero(value);
  const fixed2 = formatFiniteFixedNoNegZero(normalized, 2);
  if (Number(fixed2) === normalized) {
    return `${fixed2}%`;
  }
  return `${String(normalized)}%`;
}

function formatCutSignedKb(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? formatSignedKb(value) : 'n/a';
}

export function formatCutHumanReport(report: ReleaseCutReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release cut report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release cut report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release cut report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }

  const cp = (
    obj: Readonly<Record<string, unknown>>,
    key: string,
    label: string,
  ): unknown => safeReadProp(obj, key, `release cut report.${label}`);

  const rawSteps = assertCutReportDenseArray(
    cp(rawReport, 'steps', 'steps'),
    'steps',
  );
  const stepsSnap: Array<{
    readonly id: string;
    readonly status: unknown;
    readonly durStr: string;
    readonly summary: string;
    readonly errors: readonly string[];
  }> = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const rawStep = assertCutReportPlainObject(rawSteps[i], `steps[${i}]`);
    const stepErrors = assertCutReportDenseArray(
      cp(rawStep, 'errors', `steps[${i}].errors`),
      `steps[${i}].errors`,
    ).map((e) => formatUntrustedValue(e));
    stepsSnap.push({
      id: formatUntrustedValue(cp(rawStep, 'id', `steps[${i}].id`)),
      status: cp(rawStep, 'status', `steps[${i}].status`),
      durStr: formatCutFiniteFixed(cp(rawStep, 'durationMs', `steps[${i}].durationMs`), 1),
      summary: formatUntrustedValue(cp(rawStep, 'summary', `steps[${i}].summary`)),
      errors: stepErrors,
    });
  }

  const rawDoctor = readOwnSnapshot(rawReport, 'doctor');
  let doctorSnap: {
    readonly ok: boolean;
    readonly passedCount: string;
    readonly warnedCount: string;
    readonly failedCount: string;
    readonly skippedCount: string;
  } | null = null;
  if (rawDoctor !== undefined && rawDoctor !== null) {
    const docObj = assertCutReportPlainObject(rawDoctor, 'doctor');
    const rawDocOk = cp(docObj, 'ok', 'doctor.ok');
    if (typeof rawDocOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.doctor.ok "${formatUntrustedValue(rawDocOk)}" (expected boolean).`,
      );
    }
    doctorSnap = {
      ok: rawDocOk,
      passedCount: formatUntrustedValue(cp(docObj, 'passedCount', 'doctor.passedCount')),
      warnedCount: formatUntrustedValue(cp(docObj, 'warnedCount', 'doctor.warnedCount')),
      failedCount: formatUntrustedValue(cp(docObj, 'failedCount', 'doctor.failedCount')),
      skippedCount: formatUntrustedValue(cp(docObj, 'skippedCount', 'doctor.skippedCount')),
    };
  }

  const rawCeiling = readOwnSnapshot(rawReport, 'budgetCeiling');
  let ceilingSnap: {
    readonly ok: boolean;
    readonly maxBudgetPct: string;
    readonly peakPct: string;
    readonly evaluatedEntryCount: string;
    readonly violationCount: number;
  } | null = null;
  if (rawCeiling !== undefined && rawCeiling !== null) {
    const cObj = assertCutReportPlainObject(rawCeiling, 'budgetCeiling');
    const rawCOk = cp(cObj, 'ok', 'budgetCeiling.ok');
    if (typeof rawCOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.budgetCeiling.ok "${formatUntrustedValue(rawCOk)}" (expected boolean).`,
      );
    }
    const rawPeak = cp(cObj, 'peakUtilizationPct', 'budgetCeiling.peakUtilizationPct');
    const peakStr = formatCutBudgetPeakPct(rawPeak);
    const violEntries = assertCutReportDenseArray(
      cp(cObj, 'violations', 'budgetCeiling.violations'),
      'budgetCeiling.violations',
    );
    const rawMaxPct = cp(cObj, 'maxBudgetPct', 'budgetCeiling.maxBudgetPct');
    const maxPctStr =
      typeof rawMaxPct === 'number' && Number.isFinite(rawMaxPct)
        ? `${normalizeZero(rawMaxPct)}%`
        : 'n/a';
    ceilingSnap = {
      ok: rawCOk,
      maxBudgetPct: maxPctStr,
      peakPct: peakStr,
      evaluatedEntryCount: formatUntrustedValue(
        cp(cObj, 'evaluatedEntryCount', 'budgetCeiling.evaluatedEntryCount'),
      ),
      violationCount: violEntries.length,
    };
  }

  const rawDiff = cp(rawReport, 'diff', 'diff');
  let diffSnap: {
    readonly basePkgName: string;
    readonly basePkgVer: string;
    readonly baseShaShort: string;
    readonly headPkgName: string;
    readonly headPkgVer: string;
    readonly headShaShort: string;
    readonly jsRawBase: string;
    readonly jsRawHead: string;
    readonly jsRawDelta: string;
    readonly jsGzipBase: string;
    readonly jsGzipHead: string;
    readonly jsGzipDelta: string;
  } | null = null;
  if (rawDiff !== null && rawDiff !== undefined) {
    const diffObj = assertCutReportPlainObject(rawDiff, 'diff');
    const totalsDiff = assertCutReportPlainObject(
      cp(diffObj, 'totalsDiff', 'diff.totalsDiff'),
      'diff.totalsDiff',
    );
    const jsRawBytes = assertCutReportPlainObject(
      cp(totalsDiff, 'jsRawBytes', 'diff.totalsDiff.jsRawBytes'),
      'diff.totalsDiff.jsRawBytes',
    );
    const jsGzipBytes = assertCutReportPlainObject(
      cp(totalsDiff, 'jsGzipBytes', 'diff.totalsDiff.jsGzipBytes'),
      'diff.totalsDiff.jsGzipBytes',
    );
    const baseObj = assertCutReportPlainObject(cp(diffObj, 'base', 'diff.base'), 'diff.base');
    const headObj = assertCutReportPlainObject(cp(diffObj, 'head', 'diff.head'), 'diff.head');
    const baseShaStr = formatUntrustedValue(cp(baseObj, 'aggregateSha256', 'diff.base.aggregateSha256'));
    const headShaStr = formatUntrustedValue(cp(headObj, 'aggregateSha256', 'diff.head.aggregateSha256'));
    diffSnap = {
      basePkgName: formatUntrustedValue(cp(baseObj, 'packageName', 'diff.base.packageName')),
      basePkgVer: formatUntrustedValue(cp(baseObj, 'packageVersion', 'diff.base.packageVersion')),
      baseShaShort: baseShaStr.slice(0, 12),
      headPkgName: formatUntrustedValue(cp(headObj, 'packageName', 'diff.head.packageName')),
      headPkgVer: formatUntrustedValue(cp(headObj, 'packageVersion', 'diff.head.packageVersion')),
      headShaShort: headShaStr.slice(0, 12),
      jsRawBase: formatCutFiniteFixed(
        cp(jsRawBytes, 'baseDecimalKb', 'diff.totalsDiff.jsRawBytes.baseDecimalKb'),
        2,
      ),
      jsRawHead: formatCutFiniteFixed(
        cp(jsRawBytes, 'headDecimalKb', 'diff.totalsDiff.jsRawBytes.headDecimalKb'),
        2,
      ),
      jsRawDelta: formatCutSignedKb(
        cp(jsRawBytes, 'deltaDecimalKb', 'diff.totalsDiff.jsRawBytes.deltaDecimalKb'),
      ),
      jsGzipBase: formatCutFiniteFixed(
        cp(jsGzipBytes, 'baseDecimalKb', 'diff.totalsDiff.jsGzipBytes.baseDecimalKb'),
        2,
      ),
      jsGzipHead: formatCutFiniteFixed(
        cp(jsGzipBytes, 'headDecimalKb', 'diff.totalsDiff.jsGzipBytes.headDecimalKb'),
        2,
      ),
      jsGzipDelta: formatCutSignedKb(
        cp(jsGzipBytes, 'deltaDecimalKb', 'diff.totalsDiff.jsGzipBytes.deltaDecimalKb'),
      ),
    };
  }

  const rawSmoke = cp(rawReport, 'smoke', 'smoke');
  let smokeSnap: {
    readonly ok: boolean;
    readonly port: string;
    readonly floors: string;
    readonly subpath: string;
    readonly devParityLabel: string;
    readonly screenshots: {
      readonly passed: boolean;
      readonly fileCount: number;
      readonly shotDir: string;
    } | null;
  } | null = null;
  if (rawSmoke !== null && rawSmoke !== undefined) {
    const smokeObj = assertCutReportPlainObject(rawSmoke, 'smoke');
    const rawSmokeOk = cp(smokeObj, 'ok', 'smoke.ok');
    if (typeof rawSmokeOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.smoke.ok "${formatUntrustedValue(rawSmokeOk)}" (expected boolean).`,
      );
    }
    const smokeOpts = assertCutReportPlainObject(
      cp(smokeObj, 'options', 'smoke.options'),
      'smoke.options',
    );
    const smokeRootPreview = assertCutReportPlainObject(
      cp(smokeObj, 'rootPreview', 'smoke.rootPreview'),
      'smoke.rootPreview',
    );
    const rawDevParitySkipped = cp(smokeObj, 'devParitySkipped', 'smoke.devParitySkipped');
    if (typeof rawDevParitySkipped !== 'boolean') {
      throw new Error(
        `Invalid release cut report.smoke.devParitySkipped "${formatUntrustedValue(rawDevParitySkipped)}" (expected boolean).`,
      );
    }
    const devParitySkipped = rawDevParitySkipped;
    let devParityLabel = 'SKIPPED';
    if (!devParitySkipped) {
      const rawDevParity = cp(smokeObj, 'devParity', 'smoke.devParity');
      if (rawDevParity !== null && rawDevParity !== undefined) {
        const devParityObj = assertCutReportPlainObject(rawDevParity, 'smoke.devParity');
        const rawDevParityOk = cp(devParityObj, 'ok', 'smoke.devParity.ok');
        if (typeof rawDevParityOk !== 'boolean') {
          throw new Error(
            `Invalid release cut report.smoke.devParity.ok "${formatUntrustedValue(rawDevParityOk)}" (expected boolean).`,
          );
        }
        devParityLabel = rawDevParityOk ? 'PASS' : 'FAIL';
      } else {
        devParityLabel = 'FAIL';
      }
    }
    const rawSmokeShots = cp(smokeRootPreview, 'screenshots', 'smoke.rootPreview.screenshots');
    let smokeShotsSnap: {
      readonly passed: boolean;
      readonly fileCount: number;
      readonly shotDir: string;
    } | null = null;
    if (rawSmokeShots !== null && rawSmokeShots !== undefined) {
      const shotsObj = assertCutReportPlainObject(
        rawSmokeShots,
        'smoke.rootPreview.screenshots',
      );
      const rawShotsPassed = cp(shotsObj, 'passed', 'smoke.rootPreview.screenshots.passed');
      if (typeof rawShotsPassed !== 'boolean') {
        throw new Error(
          `Invalid release cut report.smoke.rootPreview.screenshots.passed "${formatUntrustedValue(rawShotsPassed)}" (expected boolean).`,
        );
      }
      const shotFiles = assertCutReportDenseArray(
        cp(shotsObj, 'files', 'smoke.rootPreview.screenshots.files'),
        'smoke.rootPreview.screenshots.files',
      );
      const rawOutputDir = cp(shotsObj, 'outputDir', 'smoke.rootPreview.screenshots.outputDir');
      const rawOptShotsDir = cp(smokeOpts, 'screenshotsDir', 'smoke.options.screenshotsDir');
      const shotDir =
        (typeof rawOutputDir === 'string' && rawOutputDir.length > 0 ? rawOutputDir : null) ??
        (typeof rawOptShotsDir === 'string' && rawOptShotsDir.length > 0 ? rawOptShotsDir : null) ??
        '(unknown)';
      smokeShotsSnap = {
        passed: rawShotsPassed,
        fileCount: shotFiles.length,
        shotDir,
      };
    }
    smokeSnap = {
      ok: rawSmokeOk,
      port: formatUntrustedValue(cp(smokeOpts, 'port', 'smoke.options.port')),
      floors: formatUntrustedValue(cp(smokeOpts, 'floors', 'smoke.options.floors')),
      subpath: formatUntrustedValue(cp(smokeOpts, 'subpath', 'smoke.options.subpath')),
      devParityLabel,
      screenshots: smokeShotsSnap,
    };
  }

  const rawRv = cp(rawReport, 'receiptVerification', 'receiptVerification');
  let rvSnap: {
    readonly ok: boolean;
    readonly durStr: string;
    readonly resolutionMode: string;
    readonly shotInfo: string;
  } | null = null;
  if (rawRv !== undefined && rawRv !== null) {
    const rvObj = assertCutReportPlainObject(rawRv, 'receiptVerification');
    const rawRvOk = cp(rvObj, 'ok', 'receiptVerification.ok');
    if (typeof rawRvOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.receiptVerification.ok "${formatUntrustedValue(rawRvOk)}" (expected boolean).`,
      );
    }
    const rvShots = assertCutReportPlainObject(
      cp(rvObj, 'screenshots', 'receiptVerification.screenshots'),
      'receiptVerification.screenshots',
    );
    const rawRvShotsChecked = cp(rvShots, 'checked', 'receiptVerification.screenshots.checked');
    if (typeof rawRvShotsChecked !== 'boolean') {
      throw new Error(
        `Invalid release cut report.receiptVerification.screenshots.checked "${formatUntrustedValue(rawRvShotsChecked)}" (expected boolean).`,
      );
    }
    const rawRvShotsOk = cp(rvShots, 'ok', 'receiptVerification.screenshots.ok');
    if (typeof rawRvShotsOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.receiptVerification.screenshots.ok "${formatUntrustedValue(rawRvShotsOk)}" (expected boolean).`,
      );
    }
    const rvShotFiles = assertCutReportDenseArray(
      cp(rvShots, 'files', 'receiptVerification.screenshots.files'),
      'receiptVerification.screenshots.files',
    );
    const shotInfo = rawRvShotsChecked
      ? `, screenshots=${rawRvShotsOk ? 'PASS' : 'FAIL'}(${rvShotFiles.length}/3)`
      : '';
    rvSnap = {
      ok: rawRvOk,
      durStr: formatCutFiniteFixed(cp(rvObj, 'durationMs', 'receiptVerification.durationMs'), 2),
      resolutionMode: formatUntrustedValue(
        cp(rvObj, 'resolutionMode', 'receiptVerification.resolutionMode'),
      ),
      shotInfo,
    };
  }

  const rawBundle = cp(rawReport, 'bundle', 'bundle');
  let bundleSnap: {
    readonly ok: boolean;
    readonly durStr: string;
    readonly artifactCount: string;
    readonly shotInfo: string;
    readonly shaSuffix: string;
    readonly outDir: string;
  } | null = null;
  if (rawBundle !== undefined && rawBundle !== null) {
    const bObj = assertCutReportPlainObject(rawBundle, 'bundle');
    const rawBundleOk = cp(bObj, 'ok', 'bundle.ok');
    if (typeof rawBundleOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.bundle.ok "${formatUntrustedValue(rawBundleOk)}" (expected boolean).`,
      );
    }
    const rawShotCount = cp(bObj, 'screenshotCount', 'bundle.screenshotCount');
    const shotInfo =
      typeof rawShotCount === 'number' && Number.isFinite(rawShotCount) && rawShotCount > 0
        ? `, screenshots=${rawShotCount}/3`
        : '';
    const rawShaSums = cp(bObj, 'sha256SumsSha256', 'bundle.sha256SumsSha256');
    const shaSuffix =
      typeof rawShaSums === 'string' && rawShaSums.length >= 12
        ? `, sha256sums=${rawShaSums.slice(0, 12)}`
        : '';
    bundleSnap = {
      ok: rawBundleOk,
      durStr: formatCutFiniteFixed(cp(bObj, 'durationMs', 'bundle.durationMs'), 2),
      artifactCount: formatUntrustedValue(cp(bObj, 'artifactCount', 'bundle.artifactCount')),
      shotInfo,
      shaSuffix,
      outDir: formatUntrustedValue(cp(bObj, 'outDir', 'bundle.outDir')),
    };
  }

  const failureReasonsSnap = assertCutReportDenseArray(
    cp(rawReport, 'failureReasons', 'failureReasons'),
    'failureReasons',
  ).map((r) => formatUntrustedValue(r));

  const modeStr = formatUntrustedValue(cp(rawReport, 'mode', 'mode'));
  const wallStr = formatCutFiniteFixed(cp(rawReport, 'wallDurationMs', 'wallDurationMs'), 2);
  const rawPkgName = cp(rawReport, 'packageName', 'packageName');
  const rawPkgVer = cp(rawReport, 'packageVersion', 'packageVersion');
  const outDirStr = formatUntrustedValue(cp(rawReport, 'outDir', 'outDir'));
  const rawArchivePath = cp(rawReport, 'archivePath', 'archivePath');
  const rawShaPath = cp(rawReport, 'sha256FilePath', 'sha256FilePath');
  const rawArchiveSha = cp(rawReport, 'archiveSha256', 'archiveSha256');
  const rawAggSha = cp(rawReport, 'aggregateSha256', 'aggregateSha256');
  const rawReportOutPath = cp(rawReport, 'reportOutPath', 'reportOutPath');
  const rawSummaryOutPath = readOwnSnapshot(rawReport, 'summaryOutPath');
  const rawBundleOut = cp(rawReport, 'bundleOut', 'bundleOut');

  const fmtDur = (s: string): string => (s === 'n/a' ? 'n/a' : `${s} ms`);
  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Cut — ${rawOk ? 'PASS' : 'FAIL'} (mode=${modeStr}, ${fmtDur(wallStr)})`,
  );
  if (
    rawPkgName !== null &&
    rawPkgName !== undefined &&
    rawPkgVer !== null &&
    rawPkgVer !== undefined
  ) {
    lines.push(
      `Package    : ${formatUntrustedValue(rawPkgName)}@${formatUntrustedValue(rawPkgVer)}`,
    );
  }
  lines.push(`Output Dir : ${outDirStr}`);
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
  if (rawReportOutPath !== null && rawReportOutPath !== undefined) {
    lines.push(`Report     : ${formatUntrustedValue(rawReportOutPath)}`);
  }
  if (rawSummaryOutPath !== undefined && rawSummaryOutPath !== null) {
    lines.push(`Summary    : ${formatUntrustedValue(rawSummaryOutPath)}`);
  }
  if (rawBundleOut !== undefined && rawBundleOut !== null) {
    lines.push(`Bundle Out : ${formatUntrustedValue(rawBundleOut)}`);
  }
  lines.push('');

  let maxIdLen = 16;
  for (const step of stepsSnap) {
    if (step.id.length > maxIdLen) {
      maxIdLen = step.id.length;
    }
  }
  const idWidth = maxIdLen + 2;
  for (const step of stepsSnap) {
    const tag = step.status === 'passed' ? 'PASS' : step.status === 'failed' ? 'FAIL' : 'SKIP';
    lines.push(
      `  [${tag}] ${step.id.padEnd(idWidth)} ${fmtDur(step.durStr).padStart(10)}  ${step.summary}`,
    );
    if (step.status === 'failed') {
      for (const err of step.errors.slice(0, 8)) {
        lines.push(`         -> ${err}`);
      }
      if (step.errors.length > 8) {
        lines.push(`         -> ... (+${step.errors.length - 8} more)`);
      }
    }
  }

  if (doctorSnap !== null) {
    lines.push('');
    lines.push(
      `Doctor       : ${doctorSnap.ok ? 'PASS' : 'FAIL'} (passed=${doctorSnap.passedCount}, warned=${doctorSnap.warnedCount}, failed=${doctorSnap.failedCount}, skipped=${doctorSnap.skippedCount})`,
    );
  }

  if (ceilingSnap !== null) {
    lines.push('');
    lines.push(
      `Ceiling      : ${ceilingSnap.ok ? 'PASS' : 'FAIL'} (<= ${ceilingSnap.maxBudgetPct}, peak=${ceilingSnap.peakPct}, entries=${ceilingSnap.evaluatedEntryCount}, violations=${ceilingSnap.violationCount})`,
    );
  }

  if (diffSnap !== null) {
    lines.push('');
    lines.push(
      `Diff Summary : base=${diffSnap.basePkgName}@${diffSnap.basePkgVer} [${diffSnap.baseShaShort}] -> head=${diffSnap.headPkgName}@${diffSnap.headPkgVer} [${diffSnap.headShaShort}]`,
    );
    lines.push(
      `  JS Raw     : ${diffSnap.jsRawBase} -> ${diffSnap.jsRawHead} kB (${diffSnap.jsRawDelta})`,
    );
    lines.push(
      `  JS Gzip9   : ${diffSnap.jsGzipBase} -> ${diffSnap.jsGzipHead} kB (${diffSnap.jsGzipDelta})`,
    );
  }

  if (smokeSnap !== null) {
    lines.push('');
    lines.push(
      `Smoke Summary: ${smokeSnap.ok ? 'PASS' : 'FAIL'} (port=${smokeSnap.port}, floors=${smokeSnap.floors}, subpath=${smokeSnap.subpath}, devParity=${smokeSnap.devParityLabel})`,
    );
    if (smokeSnap.screenshots !== null) {
      lines.push(
        `  Screenshots: ${smokeSnap.screenshots.passed ? 'PASS' : 'FAIL'} (${smokeSnap.screenshots.fileCount} file(s), dir=${smokeSnap.screenshots.shotDir})`,
      );
    }
  }

  if (rvSnap !== null) {
    lines.push('');
    lines.push(
      `ReceiptVerify: ${rvSnap.ok ? 'PASS' : 'FAIL'} (${fmtDur(rvSnap.durStr)}, mode=${rvSnap.resolutionMode}${rvSnap.shotInfo})`,
    );
  }

  if (bundleSnap !== null) {
    lines.push('');
    lines.push(
      `Bundle       : ${bundleSnap.ok ? 'PASS' : 'FAIL'} (${fmtDur(bundleSnap.durStr)}, files=${bundleSnap.artifactCount}${bundleSnap.shotInfo}${bundleSnap.shaSuffix})`,
    );
    lines.push(`  Bundle Dir : ${bundleSnap.outDir}`);
  }

  if (failureReasonsSnap.length > 0) {
    lines.push('');
    lines.push(`Failures (${failureReasonsSnap.length}):`);
    for (const reason of failureReasonsSnap) {
      lines.push(`  - ${reason}`);
    }
  }

  return lines.join('\n');
}

export interface FormatCutMarkdownOptions {
  readonly includePaths?: boolean;
  readonly includeUnchangedDiffChunks?: boolean;
  readonly includeNonJsDiff?: boolean;
  readonly maxErrorItems?: number;
}

const CUT_MD_CONTROL_AND_BIDI_RE =
  /[\x00-\x1f\x7f\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

function readOwnSnapshot(obj: Readonly<Record<string, unknown>>, key: string): unknown {
  try {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
  } catch (err: unknown) {
    throw new Error(`Invalid release cut report.${key}: failed reading property (${formatUnknownError(err)}).`);
  }
}

function stripCutMdControls(raw: unknown): string {
  const str = typeof raw === 'string' ? raw : formatUntrustedValue(raw);
  return str.replace(CUT_MD_CONTROL_AND_BIDI_RE, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeCutMdPlainText(raw: unknown): string {
  return stripCutMdControls(raw)
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function sanitizeCutMdCodeSpan(raw: unknown): string {
  const cleaned = stripCutMdControls(raw)
    .replace(/`/g, "'")
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  if (cleaned.length === 0) {
    return 'n/a';
  }
  return `\`${cleaned}\``;
}

function sanitizeCutMdTableCodeCell(raw: unknown): string {
  const cleaned = stripCutMdControls(raw)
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

function sanitizeCutMdTableCell(raw: unknown): string {
  const escaped = sanitizeCutMdPlainText(raw);
  return escaped.length === 0 ? '-' : escaped;
}

function formatCutMdFixed(value: unknown, digits: number): string {
  return formatFiniteFixedNoNegZero(value, digits);
}

function formatCutMdCount(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  return String(normalizeZero(value));
}

function demoteMarkdownHeadings(markdown: string, levels: number): string {
  const rawLines = markdown.split('\n');
  const out: string[] = [];
  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]!;
    if (activeFenceChar !== null) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closeMatch !== null &&
        closeMatch[1] !== undefined &&
        closeMatch[1][0] === activeFenceChar &&
        closeMatch[1].length >= activeFenceLen
      ) {
        activeFenceChar = null;
        activeFenceLen = 0;
      }
      out.push(line);
      continue;
    }

    const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (openMatch !== null && openMatch[1] !== undefined && openMatch[2] !== undefined) {
      const fenceSeq = openMatch[1];
      const info = openMatch[2];
      if (fenceSeq[0] === '~' || !info.includes('`')) {
        activeFenceChar = fenceSeq[0] === '`' ? '`' : '~';
        activeFenceLen = fenceSeq.length;
        out.push(line);
        continue;
      }
    }

    const match = /^(#{1,6})([ \t]+.*)$/.exec(line);
    if (match !== null && match[1] !== undefined && match[2] !== undefined) {
      const newLevel = Math.min(6, match[1].length + levels);
      out.push(`${'#'.repeat(newLevel)}${match[2]}`);
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

interface CappedErrorSnapshot {
  readonly items: readonly string[];
  readonly totalCount: number;
}

function snapshotCutErrorList(
  value: unknown,
  label: string,
  maxItems: number,
  redactText?: (raw: string) => string,
): CappedErrorSnapshot {
  const entries = safeReadDenseArray(value, `release cut report.${label}`);
  const items: string[] = [];
  const totalCount = entries.length;
  for (let i = 0; i < totalCount; i += 1) {
    if (items.length < maxItems) {
      const rawItem: unknown = entries[i];
      const rawText = typeof rawItem === 'string' ? rawItem : formatUntrustedValue(rawItem);
      const maybeRedacted = redactText !== undefined ? redactText(rawText) : rawText;
      const sanitized = sanitizeCutMdPlainText(maybeRedacted);
      items.push(sanitized.length > 0 ? sanitized : '-');
    }
  }
  return { items, totalCount };
}

function assertCutDenseArrayLength(value: unknown, label: string): number {
  return safeReadDenseArray(value, `release cut report.${label}`).length;
}

export function formatCutMarkdownReport(
  report: ReleaseCutReport,
  options?: FormatCutMarkdownOptions,
): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release cut report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }

  let includePaths = false;
  let includeUnchangedDiffChunks = false;
  let includeNonJsDiff = true;
  let maxErrorItems = 20;

  const rawOptions: unknown = options;
  if (rawOptions !== undefined) {
    if (!isPlainObject(rawOptions)) {
      throw new Error(
        `Invalid formatCutMarkdownReport options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
      );
    }
    const rawIncludePaths = readOwnSnapshot(rawOptions, 'includePaths');
    if (rawIncludePaths !== undefined) {
      if (typeof rawIncludePaths !== 'boolean') {
        throw new Error(
          `Invalid includePaths "${formatUntrustedValue(rawIncludePaths)}" (expected boolean).`,
        );
      }
      includePaths = rawIncludePaths;
    }
    const rawIncludeUnchanged = readOwnSnapshot(rawOptions, 'includeUnchangedDiffChunks');
    if (rawIncludeUnchanged !== undefined) {
      if (typeof rawIncludeUnchanged !== 'boolean') {
        throw new Error(
          `Invalid includeUnchangedDiffChunks "${formatUntrustedValue(rawIncludeUnchanged)}" (expected boolean).`,
        );
      }
      includeUnchangedDiffChunks = rawIncludeUnchanged;
    }
    const rawIncludeNonJs = readOwnSnapshot(rawOptions, 'includeNonJsDiff');
    if (rawIncludeNonJs !== undefined) {
      if (typeof rawIncludeNonJs !== 'boolean') {
        throw new Error(
          `Invalid includeNonJsDiff "${formatUntrustedValue(rawIncludeNonJs)}" (expected boolean).`,
        );
      }
      includeNonJsDiff = rawIncludeNonJs;
    }
    const rawMaxErrorItems = readOwnSnapshot(rawOptions, 'maxErrorItems');
    if (rawMaxErrorItems !== undefined) {
      if (
        typeof rawMaxErrorItems !== 'number' ||
        !Number.isSafeInteger(rawMaxErrorItems) ||
        rawMaxErrorItems < 1 ||
        rawMaxErrorItems > 1000
      ) {
        throw new Error(
          `Invalid maxErrorItems "${formatUntrustedValue(rawMaxErrorItems)}" (expected integer in [1, 1000]).`,
        );
      }
      maxErrorItems = rawMaxErrorItems;
    }
  }

  // Single-read top-level report snapshots
  const rawOk = readOwnSnapshot(rawReport, 'ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release cut report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const ok = rawOk;
  const rawMode = readOwnSnapshot(rawReport, 'mode');
  const rawWallMs = readOwnSnapshot(rawReport, 'wallDurationMs');
  const rawPkgName = readOwnSnapshot(rawReport, 'packageName');
  const rawPkgVer = readOwnSnapshot(rawReport, 'packageVersion');
  const rawRepoRoot = readOwnSnapshot(rawReport, 'repoRoot');
  const rawOutDir = readOwnSnapshot(rawReport, 'outDir');
  const rawReleaseDir = readOwnSnapshot(rawReport, 'releaseDir');
  const rawOutFile = readOwnSnapshot(rawReport, 'outFile');
  const rawArchivePath = readOwnSnapshot(rawReport, 'archivePath');
  const rawShaPath = readOwnSnapshot(rawReport, 'sha256FilePath');
  const rawArchiveSha = readOwnSnapshot(rawReport, 'archiveSha256');
  const rawAggSha = readOwnSnapshot(rawReport, 'aggregateSha256');
  const rawReportOutPath = readOwnSnapshot(rawReport, 'reportOutPath');
  const rawSummaryOutPath = readOwnSnapshot(rawReport, 'summaryOutPath');
  const rawBundleOut = readOwnSnapshot(rawReport, 'bundleOut');
  const rawStepsValue = readOwnSnapshot(rawReport, 'steps');
  const rawDoctor = readOwnSnapshot(rawReport, 'doctor');
  const rawBudgetCeiling = readOwnSnapshot(rawReport, 'budgetCeiling');
  const rawDiff = readOwnSnapshot(rawReport, 'diff');
  const rawSmoke = readOwnSnapshot(rawReport, 'smoke');
  const rawRv = readOwnSnapshot(rawReport, 'receiptVerification');
  const rawBundle = readOwnSnapshot(rawReport, 'bundle');
  const rawFailures = readOwnSnapshot(rawReport, 'failureReasons');

  // Collect all host path targets across top-level, smoke, receiptVerification, and bundle BEFORE compiling
  // a single precompiled Markdown redactor (zero per-row RegExp recompilation and complete cross-section redaction).
  const mdPathTargets: Array<{ readonly path: string | null; readonly token: string }> = [
    { path: typeof rawBundleOut === 'string' ? rawBundleOut : null, token: '<bundleOut>' },
    { path: typeof rawSummaryOutPath === 'string' ? rawSummaryOutPath : null, token: '<summaryOut>' },
    { path: typeof rawReportOutPath === 'string' ? rawReportOutPath : null, token: '<reportOut>' },
    { path: typeof rawShaPath === 'string' ? rawShaPath : null, token: '<sha256File>' },
    { path: typeof rawArchivePath === 'string' ? rawArchivePath : null, token: '<archive>' },
    { path: typeof rawOutFile === 'string' ? rawOutFile : null, token: '<outFile>' },
    { path: typeof rawReleaseDir === 'string' ? rawReleaseDir : null, token: '<releaseDir>' },
    { path: typeof rawOutDir === 'string' ? rawOutDir : null, token: '<outDir>' },
    { path: typeof rawRepoRoot === 'string' ? rawRepoRoot : null, token: '<repoRoot>' },
  ];
  const pushHostPathTarget = (val: unknown, token: string): void => {
    if (typeof val === 'string' && val.length > 0) {
      mdPathTargets.push({ path: val, token });
    }
  };
  const snapshotRawErrorList = (
    value: unknown,
    label: string,
  ): { readonly rawTexts: readonly string[]; readonly totalCount: number } => {
    const entries = safeReadDenseArray(value, `release cut report.${label}`);
    const rawTexts: string[] = [];
    for (let i = 0; i < entries.length && rawTexts.length < maxErrorItems; i += 1) {
      const item: unknown = entries[i];
      rawTexts.push(typeof item === 'string' ? item : formatUntrustedValue(item));
    }
    return { rawTexts, totalCount: entries.length };
  };

  // Iterative single-read snapshot of `steps` (handles 200k+ steps without recursion or stack spread).
  // Deferred redaction runs after smoke/bundle path collection so screenshot/bundle dirs are redacted everywhere.
  const rawStepsEntries = safeReadDenseArray(rawStepsValue, 'release cut report.steps');
  const rawStepsSnap: Array<{
    readonly idCode: string;
    readonly idSpan: string;
    readonly statusLabel: string;
    readonly durCell: string;
    readonly rawSummaryText: string;
    readonly isFailed: boolean;
    readonly rawErrorTexts: readonly string[];
    readonly totalErrorCount: number;
  }> = [];
  for (let i = 0; i < rawStepsEntries.length; i += 1) {
    const rawStep = assertCutReportPlainObject(rawStepsEntries[i], `steps[${i}]`);
    const rawStepOk = readOwnSnapshot(rawStep, 'ok');
    if (typeof rawStepOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.steps[${i}].ok "${formatUntrustedValue(rawStepOk)}" (expected boolean).`,
      );
    }
    const rawStepId = readOwnSnapshot(rawStep, 'id');
    const rawStepStatus = readOwnSnapshot(rawStep, 'status');
    const rawStepDuration = readOwnSnapshot(rawStep, 'durationMs');
    const rawStepSummary = readOwnSnapshot(rawStep, 'summary');
    const rawStepErrors = readOwnSnapshot(rawStep, 'errors');

    const stepErrEntries = safeReadDenseArray(rawStepErrors, `release cut report.steps[${i}].errors`);
    const rawErrorTexts: string[] = [];
    for (let j = 0; j < stepErrEntries.length && rawErrorTexts.length < maxErrorItems; j += 1) {
      const item: unknown = stepErrEntries[j];
      rawErrorTexts.push(typeof item === 'string' ? item : formatUntrustedValue(item));
    }
    const idCode = sanitizeCutMdTableCodeCell(rawStepId);
    const statusLabel =
      rawStepStatus === 'passed'
        ? 'PASS'
        : rawStepStatus === 'failed'
          ? 'FAIL'
          : rawStepStatus === 'skipped'
            ? 'SKIP'
            : sanitizeCutMdTableCell(rawStepStatus);
    const durStr = formatCutMdFixed(rawStepDuration, 1);
    const durCell = durStr === 'n/a' ? 'n/a' : `${durStr} ms`;
    const rawSummaryText =
      typeof rawStepSummary === 'string' ? rawStepSummary : formatUntrustedValue(rawStepSummary);
    rawStepsSnap.push({
      idCode,
      idSpan: sanitizeCutMdCodeSpan(rawStepId),
      statusLabel,
      durCell,
      rawSummaryText,
      isFailed: rawStepStatus === 'failed' || !rawStepOk,
      rawErrorTexts,
      totalErrorCount: stepErrEntries.length,
    });
  }

  // Embedded doctor snapshot (single-read plain copy so docObj getters are NEVER double-read,
  // and BOTH doctor.repoRoot & doctor.chromePath are collected into mdPathTargets!)
  let demotedDoctorMd: string | null = null;
  if (rawDoctor !== null && rawDoctor !== undefined) {
    const docObj = assertCutReportPlainObject(rawDoctor, 'doctor');
    const docRepoRootVal = readOwnSnapshot(docObj, 'repoRoot');
    const docChromePathVal = readOwnSnapshot(docObj, 'chromePath');
    pushHostPathTarget(docRepoRootVal, '<repoRoot>');
    pushHostPathTarget(docChromePathVal, '<chromePath>');
    const rawDocChecksVal = readOwnSnapshot(docObj, 'checks');
    const docCheckEntries = safeReadDenseArray(rawDocChecksVal, 'release cut report.doctor.checks');
    const clonedDocChecks: unknown[] = [];
    for (let i = 0; i < docCheckEntries.length; i += 1) {
      const cObj = assertCutReportPlainObject(docCheckEntries[i], `doctor.checks[${i}]`);
      clonedDocChecks.push({
        id: readOwnSnapshot(cObj, 'id'),
        label: readOwnSnapshot(cObj, 'label'),
        status: readOwnSnapshot(cObj, 'status'),
        ok: readOwnSnapshot(cObj, 'ok'),
        durationMs: readOwnSnapshot(cObj, 'durationMs'),
        summary: readOwnSnapshot(cObj, 'summary'),
        details: safeReadDenseArray(
          readOwnSnapshot(cObj, 'details'),
          `release cut report.doctor.checks[${i}].details`,
        ),
        remediation: safeReadDenseArray(
          readOwnSnapshot(cObj, 'remediation'),
          `release cut report.doctor.checks[${i}].remediation`,
        ),
      });
    }
    const singleReadDocSnapshot = {
      ok: readOwnSnapshot(docObj, 'ok'),
      repoRoot: docRepoRootVal,
      nodeVersion: readOwnSnapshot(docObj, 'nodeVersion'),
      platform: readOwnSnapshot(docObj, 'platform'),
      requireCleanGit: readOwnSnapshot(docObj, 'requireCleanGit'),
      checkSmoke: readOwnSnapshot(docObj, 'checkSmoke'),
      smokePort: readOwnSnapshot(docObj, 'smokePort'),
      chromePath: docChromePathVal,
      wallDurationMs: readOwnSnapshot(docObj, 'wallDurationMs'),
      passedCount: readOwnSnapshot(docObj, 'passedCount'),
      warnedCount: readOwnSnapshot(docObj, 'warnedCount'),
      failedCount: readOwnSnapshot(docObj, 'failedCount'),
      skippedCount: readOwnSnapshot(docObj, 'skippedCount'),
      checks: clonedDocChecks,
      failureReasons: safeReadDenseArray(
        readOwnSnapshot(docObj, 'failureReasons'),
        'release cut report.doctor.failureReasons',
      ),
      warnings: safeReadDenseArray(
        readOwnSnapshot(docObj, 'warnings'),
        'release cut report.doctor.warnings',
      ),
    };
    const docMd = formatDoctorMarkdownReport(
      singleReadDocSnapshot as unknown as ReleaseDoctorReport,
      { includePaths },
    ).trimEnd();
    demotedDoctorMd = demoteMarkdownHeadings(docMd, 2);
  }

  // Budget utilization ceiling snapshot (strict boolean + finite maxBudgetPct + dense violations)
  let ceilingMdSnap: {
    readonly ok: boolean;
    readonly maxBudgetPctCode: string;
    readonly peakPctStr: string;
    readonly evaluatedCountStr: string;
    readonly rawViolationTexts: readonly string[];
    readonly totalViolationCount: number;
  } | null = null;
  if (rawBudgetCeiling !== null && rawBudgetCeiling !== undefined) {
    const cObj = assertCutReportPlainObject(rawBudgetCeiling, 'budgetCeiling');
    const rawCOk = readOwnSnapshot(cObj, 'ok');
    if (typeof rawCOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.budgetCeiling.ok "${formatUntrustedValue(rawCOk)}" (expected boolean).`,
      );
    }
    const rawMaxPct = readOwnSnapshot(cObj, 'maxBudgetPct');
    const maxBudgetPctCode =
      typeof rawMaxPct === 'number' && Number.isFinite(rawMaxPct)
        ? sanitizeCutMdCodeSpan(`${normalizeZero(rawMaxPct)}%`)
        : 'n/a';
    const rawPeak = readOwnSnapshot(cObj, 'peakUtilizationPct');
    const peakFormatted = formatCutBudgetPeakPct(rawPeak);
    const violEntries = safeReadDenseArray(
      readOwnSnapshot(cObj, 'violations'),
      'release cut report.budgetCeiling.violations',
    );
    const rawViolationTexts: string[] = [];
    for (let i = 0; i < violEntries.length && rawViolationTexts.length < maxErrorItems; i += 1) {
      const entry = violEntries[i];
      if (isPlainObject(entry)) {
        const msg = readOwnSnapshot(entry, 'message');
        rawViolationTexts.push(typeof msg === 'string' ? msg : formatUntrustedValue(msg));
      } else {
        rawViolationTexts.push(formatUntrustedValue(entry));
      }
    }
    ceilingMdSnap = {
      ok: rawCOk,
      maxBudgetPctCode,
      peakPctStr: peakFormatted === 'n/a' ? 'n/a' : sanitizeCutMdCodeSpan(peakFormatted),
      evaluatedCountStr: formatCutMdCount(readOwnSnapshot(cObj, 'evaluatedEntryCount')),
      rawViolationTexts,
      totalViolationCount: violEntries.length,
    };
  }

  // Embedded diff snapshot (delegates to Commit 19 hardened formatDiffMarkdownReport + heading demotion)
  let demotedDiffMd: string | null = null;
  if (rawDiff !== null && rawDiff !== undefined) {
    const diffObj = assertCutReportPlainObject(rawDiff, 'diff');
    const diffMd = formatDiffMarkdownReport(diffObj as unknown as ReleaseDiffReport, {
      includeInputPaths: includePaths,
      includeUnchangedChunks: includeUnchangedDiffChunks,
      includeNonJs: includeNonJsDiff,
    });
    demotedDiffMd = demoteMarkdownHeadings(diffMd, 2);
  }

  // Smoke snapshot (strict boolean checks matching Commit 21b)
  let smokeSnap: {
    readonly ok: boolean;
    readonly portCode: string;
    readonly floorsCode: string;
    readonly subpathCode: string;
    readonly devParityLabel: string;
    readonly screenshots: {
      readonly passed: boolean;
      readonly fileCount: number;
      readonly shotDirCode: string | null;
    } | null;
  } | null = null;
  if (rawSmoke !== null && rawSmoke !== undefined) {
    const smokeObj = assertCutReportPlainObject(rawSmoke, 'smoke');
    const rawSmokeOk = readOwnSnapshot(smokeObj, 'ok');
    if (typeof rawSmokeOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.smoke.ok "${formatUntrustedValue(rawSmokeOk)}" (expected boolean).`,
      );
    }
    const smokeOpts = assertCutReportPlainObject(
      readOwnSnapshot(smokeObj, 'options'),
      'smoke.options',
    );
    const smokeRootPreview = assertCutReportPlainObject(
      readOwnSnapshot(smokeObj, 'rootPreview'),
      'smoke.rootPreview',
    );
    const rawRootPreviewOk = readOwnSnapshot(smokeRootPreview, 'ok');
    if (rawRootPreviewOk !== undefined && typeof rawRootPreviewOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.smoke.rootPreview.ok "${formatUntrustedValue(rawRootPreviewOk)}" (expected boolean).`,
      );
    }
    const rawDevParitySkipped = readOwnSnapshot(smokeObj, 'devParitySkipped');
    if (typeof rawDevParitySkipped !== 'boolean') {
      throw new Error(
        `Invalid release cut report.smoke.devParitySkipped "${formatUntrustedValue(rawDevParitySkipped)}" (expected boolean).`,
      );
    }
    let devParityLabel = 'SKIPPED';
    if (!rawDevParitySkipped) {
      const rawDevParity = readOwnSnapshot(smokeObj, 'devParity');
      if (rawDevParity !== null && rawDevParity !== undefined) {
        const devParityObj = assertCutReportPlainObject(rawDevParity, 'smoke.devParity');
        const rawDevParityOk = readOwnSnapshot(devParityObj, 'ok');
        if (typeof rawDevParityOk !== 'boolean') {
          throw new Error(
            `Invalid release cut report.smoke.devParity.ok "${formatUntrustedValue(rawDevParityOk)}" (expected boolean).`,
          );
        }
        devParityLabel = rawDevParityOk ? 'PASS' : 'FAIL';
      } else {
        devParityLabel = 'FAIL';
      }
    }

    const rawOptPort = readOwnSnapshot(smokeOpts, 'port');
    const rawOptFloors = readOwnSnapshot(smokeOpts, 'floors');
    const rawOptSubpath = readOwnSnapshot(smokeOpts, 'subpath');
    const rawOptShotsDir = readOwnSnapshot(smokeOpts, 'screenshotsDir');

    const rawSmokeShots = readOwnSnapshot(smokeRootPreview, 'screenshots');
    let smokeShotsSnap: {
      readonly passed: boolean;
      readonly fileCount: number;
      readonly shotDirCode: string | null;
    } | null = null;
    if (rawSmokeShots !== null && rawSmokeShots !== undefined) {
      const shotsObj = assertCutReportPlainObject(
        rawSmokeShots,
        'smoke.rootPreview.screenshots',
      );
      const rawShotsPassed = readOwnSnapshot(shotsObj, 'passed');
      if (typeof rawShotsPassed !== 'boolean') {
        throw new Error(
          `Invalid release cut report.smoke.rootPreview.screenshots.passed "${formatUntrustedValue(rawShotsPassed)}" (expected boolean).`,
        );
      }
      const shotFileCount = assertCutDenseArrayLength(
        readOwnSnapshot(shotsObj, 'files'),
        'smoke.rootPreview.screenshots.files',
      );
      const rawOutputDir = readOwnSnapshot(shotsObj, 'outputDir');
      if (typeof rawOutputDir === 'string' && rawOutputDir.length > 0) {
        mdPathTargets.push({ path: rawOutputDir, token: '<screenshotsDir>' });
      }
      if (typeof rawOptShotsDir === 'string' && rawOptShotsDir.length > 0) {
        mdPathTargets.push({ path: rawOptShotsDir, token: '<screenshotsDir>' });
      }
      let shotDirCode: string | null = null;
      if (includePaths) {
        const cleanOutDir =
          typeof rawOutputDir === 'string' ? stripCutMdControls(rawOutputDir) : '';
        const cleanOptDir =
          typeof rawOptShotsDir === 'string' ? stripCutMdControls(rawOptShotsDir) : '';
        const chosen = cleanOutDir.length > 0 ? cleanOutDir : cleanOptDir;
        shotDirCode = chosen.length > 0 ? sanitizeCutMdCodeSpan(chosen) : null;
      }
      smokeShotsSnap = {
        passed: rawShotsPassed,
        fileCount: shotFileCount,
        shotDirCode,
      };
    }

    smokeSnap = {
      ok: rawSmokeOk,
      portCode: sanitizeCutMdCodeSpan(rawOptPort),
      floorsCode: sanitizeCutMdCodeSpan(rawOptFloors),
      subpathCode: sanitizeCutMdCodeSpan(rawOptSubpath),
      devParityLabel,
      screenshots: smokeShotsSnap,
    };
  }

  // Receipt verification snapshot (strict boolean checks matching Commit 21b)
  let rvSnap: {
    readonly ok: boolean;
    readonly durStr: string;
    readonly resolutionModeCode: string;
    readonly screenshotsChecked: boolean;
    readonly screenshotsOk: boolean;
    readonly screenshotFileCount: number;
    readonly errors: CappedErrorSnapshot | null;
  } | null = null;
  if (rawRv !== null && rawRv !== undefined) {
    const rvObj = assertCutReportPlainObject(rawRv, 'receiptVerification');
    const rawRvOk = readOwnSnapshot(rvObj, 'ok');
    if (typeof rawRvOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.receiptVerification.ok "${formatUntrustedValue(rawRvOk)}" (expected boolean).`,
      );
    }
    const rvShots = assertCutReportPlainObject(
      readOwnSnapshot(rvObj, 'screenshots'),
      'receiptVerification.screenshots',
    );
    const rawRvShotsChecked = readOwnSnapshot(rvShots, 'checked');
    if (typeof rawRvShotsChecked !== 'boolean') {
      throw new Error(
        `Invalid release cut report.receiptVerification.screenshots.checked "${formatUntrustedValue(rawRvShotsChecked)}" (expected boolean).`,
      );
    }
    const rawRvShotsOk = readOwnSnapshot(rvShots, 'ok');
    if (typeof rawRvShotsOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.receiptVerification.screenshots.ok "${formatUntrustedValue(rawRvShotsOk)}" (expected boolean).`,
      );
    }
    const rvShotCount = assertCutDenseArrayLength(
      readOwnSnapshot(rvShots, 'files'),
      'receiptVerification.screenshots.files',
    );
    pushHostPathTarget(readOwnSnapshot(rvObj, 'receiptPath'), '<reportOut>');
    pushHostPathTarget(readOwnSnapshot(rvObj, 'bundleDir'), '<bundleOut>');
    pushHostPathTarget(readOwnSnapshot(rvObj, 'archivePath'), '<archive>');
    pushHostPathTarget(readOwnSnapshot(rvObj, 'sha256FilePath'), '<sha256File>');
    pushHostPathTarget(readOwnSnapshot(rvShots, 'resolvedDir'), '<screenshotsDir>');
    const rawRvErrors = readOwnSnapshot(rvObj, 'errors');
    const rvRawErrorsSnap =
      rawRvErrors !== undefined
        ? snapshotRawErrorList(rawRvErrors, 'receiptVerification.errors')
        : null;
    rvSnap = {
      ok: rawRvOk,
      durStr: formatCutMdFixed(readOwnSnapshot(rvObj, 'durationMs'), 2),
      resolutionModeCode: sanitizeCutMdCodeSpan(readOwnSnapshot(rvObj, 'resolutionMode')),
      screenshotsChecked: rawRvShotsChecked,
      screenshotsOk: rawRvShotsOk,
      screenshotFileCount: rvShotCount,
      errors:
        rvRawErrorsSnap !== null
          ? { items: rvRawErrorsSnap.rawTexts, totalCount: rvRawErrorsSnap.totalCount }
          : null,
    };
  }

  // Bundle summary snapshot (strict boolean checks matching Commit 21b)
  let bundleSnap: {
    readonly ok: boolean;
    readonly durStr: string;
    readonly artifactCountStr: string;
    readonly screenshotCount: number;
    readonly shaSumsShortCode: string | null;
    readonly budgetsOk: boolean | null;
    readonly smokeIncluded: boolean | null;
    readonly outDirCode: string | null;
    readonly errors: CappedErrorSnapshot | null;
  } | null = null;
  if (rawBundle !== null && rawBundle !== undefined) {
    const bObj = assertCutReportPlainObject(rawBundle, 'bundle');
    const rawBundleOk = readOwnSnapshot(bObj, 'ok');
    if (typeof rawBundleOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.bundle.ok "${formatUntrustedValue(rawBundleOk)}" (expected boolean).`,
      );
    }
    const rawBudgetsOk = readOwnSnapshot(bObj, 'budgetsOk');
    if (rawBudgetsOk !== undefined && typeof rawBudgetsOk !== 'boolean') {
      throw new Error(
        `Invalid release cut report.bundle.budgetsOk "${formatUntrustedValue(rawBudgetsOk)}" (expected boolean).`,
      );
    }
    const rawSmokeIncluded = readOwnSnapshot(bObj, 'smokeIncluded');
    if (rawSmokeIncluded !== undefined && typeof rawSmokeIncluded !== 'boolean') {
      throw new Error(
        `Invalid release cut report.bundle.smokeIncluded "${formatUntrustedValue(rawSmokeIncluded)}" (expected boolean).`,
      );
    }
    const rawShotCount = readOwnSnapshot(bObj, 'screenshotCount');
    const normalizedShotCount =
      typeof rawShotCount === 'number' && Number.isFinite(rawShotCount) && rawShotCount > 0
        ? normalizeZero(rawShotCount)
        : 0;
    const rawShaSums = readOwnSnapshot(bObj, 'sha256SumsSha256');
    const cleanShaSums = typeof rawShaSums === 'string' ? stripCutMdControls(rawShaSums) : '';
    const shaSumsShortCode =
      cleanShaSums.length > 0 ? sanitizeCutMdCodeSpan(cleanShaSums.slice(0, 12)) : null;
    const rawBundleOutDir = readOwnSnapshot(bObj, 'outDir');
    pushHostPathTarget(rawBundleOutDir, '<bundleOut>');
    pushHostPathTarget(readOwnSnapshot(bObj, 'screensDir'), '<screenshotsDir>');
    pushHostPathTarget(readOwnSnapshot(bObj, 'receiptPath'), '<reportOut>');
    pushHostPathTarget(readOwnSnapshot(bObj, 'archivePath'), '<archive>');
    pushHostPathTarget(readOwnSnapshot(bObj, 'sha256FilePath'), '<sha256File>');
    pushHostPathTarget(readOwnSnapshot(bObj, 'releaseNotesPath'), '<bundleOut>/RELEASE_NOTES.md');
    pushHostPathTarget(readOwnSnapshot(bObj, 'sha256SumsPath'), '<bundleOut>/SHA256SUMS');
    const cleanBundleOutDir =
      includePaths && typeof rawBundleOutDir === 'string'
        ? stripCutMdControls(rawBundleOutDir)
        : '';
    const rawBundleErrors = readOwnSnapshot(bObj, 'errors');
    const bundleRawErrorsSnap =
      rawBundleErrors !== undefined
        ? snapshotRawErrorList(rawBundleErrors, 'bundle.errors')
        : null;
    bundleSnap = {
      ok: rawBundleOk,
      durStr: formatCutMdFixed(readOwnSnapshot(bObj, 'durationMs'), 2),
      artifactCountStr: formatCutMdCount(readOwnSnapshot(bObj, 'artifactCount')),
      screenshotCount: normalizedShotCount,
      shaSumsShortCode,
      budgetsOk: rawBudgetsOk ?? null,
      smokeIncluded: rawSmokeIncluded ?? null,
      outDirCode: cleanBundleOutDir.length > 0 ? sanitizeCutMdCodeSpan(cleanBundleOutDir) : null,
      errors:
        bundleRawErrorsSnap !== null
          ? { items: bundleRawErrorsSnap.rawTexts, totalCount: bundleRawErrorsSnap.totalCount }
          : null,
    };
  }

  // Compile the Markdown host-path redactor ONCE with all collected host paths across every section
  const redactCutMdText: (raw: string) => string = includePaths
    ? (raw: string): string => raw
    : createMarkdownHostPathRedactor(mdPathTargets, process.platform === 'win32');

  const finalizeErrorSnapshot = (rawSnap: CappedErrorSnapshot | null): CappedErrorSnapshot | null => {
    if (rawSnap === null) {
      return null;
    }
    const items: string[] = [];
    for (let i = 0; i < rawSnap.items.length; i += 1) {
      const sanitized = sanitizeCutMdPlainText(redactCutMdText(rawSnap.items[i]!));
      items.push(sanitized.length > 0 ? sanitized : '-');
    }
    return { items, totalCount: rawSnap.totalCount };
  };

  if (rvSnap !== null) {
    rvSnap = { ...rvSnap, errors: finalizeErrorSnapshot(rvSnap.errors) };
  }
  if (bundleSnap !== null) {
    bundleSnap = { ...bundleSnap, errors: finalizeErrorSnapshot(bundleSnap.errors) };
  }

  // Iterative single-read snapshot of `failureReasons`
  const failuresSnap = snapshotCutErrorList(
    rawFailures,
    'failureReasons',
    maxErrorItems,
    redactCutMdText,
  );

  // Materialize redacted step table rows & failed-step error blocks with complete mdPathTargets
  const stepTableRows: string[] = [];
  const failedStepErrorBlocks: Array<{
    readonly idCode: string;
    readonly errors: CappedErrorSnapshot;
  }> = [];
  for (let i = 0; i < rawStepsSnap.length; i += 1) {
    const step = rawStepsSnap[i]!;
    const summaryCell = sanitizeCutMdTableCell(redactCutMdText(step.rawSummaryText));
    stepTableRows.push(`| ${step.idCode} | ${step.statusLabel} | ${step.durCell} | ${summaryCell} |`);
    if (step.isFailed && step.totalErrorCount > 0) {
      const items: string[] = [];
      for (let j = 0; j < step.rawErrorTexts.length; j += 1) {
        const sanitized = sanitizeCutMdPlainText(redactCutMdText(step.rawErrorTexts[j]!));
        items.push(sanitized.length > 0 ? sanitized : '-');
      }
      failedStepErrorBlocks.push({
        idCode: step.idSpan,
        errors: { items, totalCount: step.totalErrorCount },
      });
    }
  }

  // Assemble deterministic LF-only GFM output (iterative pushes, zero stack spreads)
  const lines: string[] = [];
  const overallStatus = ok ? 'PASS' : 'FAIL';
  const wallStr = formatCutMdFixed(rawWallMs, 2);
  lines.push(`# Nightcodex Release Cut — ${overallStatus}`);
  lines.push('');
  lines.push(`- **Status**: \`${overallStatus}\``);
  lines.push(`- **Mode**: ${sanitizeCutMdCodeSpan(rawMode)}`);
  lines.push(`- **Duration**: ${wallStr === 'n/a' ? 'n/a' : `\`${wallStr} ms\``}`);

  if (
    rawPkgName !== null &&
    rawPkgName !== undefined &&
    rawPkgVer !== null &&
    rawPkgVer !== undefined
  ) {
    const cleanPkgName = stripCutMdControls(rawPkgName);
    const cleanPkgVer = stripCutMdControls(rawPkgVer);
    if (cleanPkgName.length > 0 || cleanPkgVer.length > 0) {
      lines.push(`- **Package**: ${sanitizeCutMdCodeSpan(`${cleanPkgName}@${cleanPkgVer}`)}`);
    }
  }

  const pushOptionalCodeBullet = (label: string, rawValue: unknown): void => {
    if (rawValue === null || rawValue === undefined) {
      return;
    }
    const cleaned = stripCutMdControls(rawValue);
    if (cleaned.length > 0) {
      lines.push(`- **${label}**: ${sanitizeCutMdCodeSpan(cleaned)}`);
    }
  };

  pushOptionalCodeBullet('Archive SHA-256', rawArchiveSha);
  pushOptionalCodeBullet('Build SHA-256', rawAggSha);

  if (includePaths) {
    pushOptionalCodeBullet('Repo Root', rawRepoRoot);
    pushOptionalCodeBullet('Output Dir', rawOutDir);
    pushOptionalCodeBullet('Release Dir', rawReleaseDir);
    pushOptionalCodeBullet('Out File', rawOutFile);
    pushOptionalCodeBullet('Archive', rawArchivePath);
    pushOptionalCodeBullet('Checksum', rawShaPath);
    pushOptionalCodeBullet('Report', rawReportOutPath);
    pushOptionalCodeBullet('Summary', rawSummaryOutPath);
    pushOptionalCodeBullet('Bundle Out', rawBundleOut);
  }

  lines.push('');
  lines.push('## Pipeline Stages');
  lines.push('');
  if (stepTableRows.length > 0) {
    lines.push('| Stage | Status | Duration | Summary |');
    lines.push('| --- | --- | ---: | --- |');
    for (let i = 0; i < stepTableRows.length; i += 1) {
      lines.push(stepTableRows[i]!);
    }
  } else {
    lines.push('_No pipeline stages recorded._');
  }

  if (failedStepErrorBlocks.length > 0) {
    lines.push('');
    lines.push('### Stage Errors');
    lines.push('');
    for (let i = 0; i < failedStepErrorBlocks.length; i += 1) {
      const block = failedStepErrorBlocks[i]!;
      lines.push(`- ${block.idCode} (${block.errors.totalCount} error(s)):`);
      for (let j = 0; j < block.errors.items.length; j += 1) {
        lines.push(`  - ${block.errors.items[j]!}`);
      }
      if (block.errors.totalCount > block.errors.items.length) {
        lines.push(
          `  - _... (+${block.errors.totalCount - block.errors.items.length} more error(s) omitted)_`,
        );
      }
    }
  }

  if (demotedDoctorMd !== null) {
    lines.push('');
    lines.push('## Environment Doctor');
    lines.push('');
    lines.push(demotedDoctorMd);
  }

  if (ceilingMdSnap !== null) {
    lines.push('');
    lines.push('## Budget Utilization Ceiling');
    lines.push('');
    lines.push(
      `- **Status**: \`${ceilingMdSnap.ok ? 'PASS' : 'FAIL'}\` (ceiling=${ceilingMdSnap.maxBudgetPctCode}, peak=${ceilingMdSnap.peakPctStr}, entries=\`${ceilingMdSnap.evaluatedCountStr}\`, violations=\`${ceilingMdSnap.totalViolationCount}\`)`,
    );
    if (ceilingMdSnap.totalViolationCount > 0) {
      for (let i = 0; i < ceilingMdSnap.rawViolationTexts.length; i += 1) {
        const cleaned = sanitizeCutMdPlainText(redactCutMdText(ceilingMdSnap.rawViolationTexts[i]!));
        lines.push(`- ${cleaned.length > 0 ? cleaned : '-'}`);
      }
      if (ceilingMdSnap.totalViolationCount > ceilingMdSnap.rawViolationTexts.length) {
        lines.push(
          `- _... (+${ceilingMdSnap.totalViolationCount - ceilingMdSnap.rawViolationTexts.length} more violation(s) omitted)_`,
        );
      }
    }
  }

  if (demotedDiffMd !== null) {
    lines.push('');
    lines.push('## Size & Budget Diff');
    lines.push('');
    lines.push(demotedDiffMd);
  }

  if (smokeSnap !== null) {
    lines.push('');
    lines.push('## Live Preview Smoke');
    lines.push('');
    lines.push(`- **Status**: \`${smokeSnap.ok ? 'PASS' : 'FAIL'}\``);
    lines.push(
      `- **Config**: port=${smokeSnap.portCode}, floors=${smokeSnap.floorsCode}, subpath=${smokeSnap.subpathCode}, devParity=\`${smokeSnap.devParityLabel}\``,
    );
    if (smokeSnap.screenshots !== null) {
      const dirSuffix =
        smokeSnap.screenshots.shotDirCode !== null
          ? `, dir=${smokeSnap.screenshots.shotDirCode}`
          : '';
      lines.push(
        `- **Screenshots**: \`${smokeSnap.screenshots.passed ? 'PASS' : 'FAIL'}\` (\`${smokeSnap.screenshots.fileCount}\` file(s)${dirSuffix})`,
      );
    }
  }

  if (rvSnap !== null) {
    lines.push('');
    lines.push('## Receipt Verification');
    lines.push('');
    const rvDurPart = rvSnap.durStr === 'n/a' ? 'n/a' : `\`${rvSnap.durStr} ms\``;
    lines.push(
      `- **Status**: \`${rvSnap.ok ? 'PASS' : 'FAIL'}\` (${rvDurPart}, mode=${rvSnap.resolutionModeCode})`,
    );
    if (rvSnap.screenshotsChecked) {
      lines.push(
        `- **Screenshots**: \`${rvSnap.screenshotsOk ? 'PASS' : 'FAIL'}\` (\`${rvSnap.screenshotFileCount}/3\`)`,
      );
    }
    if (rvSnap.errors !== null && rvSnap.errors.totalCount > 0) {
      lines.push(`- **Errors (${rvSnap.errors.totalCount})**:`);
      for (let i = 0; i < rvSnap.errors.items.length; i += 1) {
        lines.push(`  - ${rvSnap.errors.items[i]!}`);
      }
      if (rvSnap.errors.totalCount > rvSnap.errors.items.length) {
        lines.push(
          `  - _... (+${rvSnap.errors.totalCount - rvSnap.errors.items.length} more error(s) omitted)_`,
        );
      }
    }
  }

  if (bundleSnap !== null) {
    lines.push('');
    lines.push('## Release Handoff Bundle');
    lines.push('');
    const bDurPart = bundleSnap.durStr === 'n/a' ? 'n/a' : `\`${bundleSnap.durStr} ms\``;
    const shotSuffix =
      bundleSnap.screenshotCount > 0 ? `, screenshots=\`${bundleSnap.screenshotCount}/3\`` : '';
    const shaSuffix =
      bundleSnap.shaSumsShortCode !== null ? `, sha256sums=${bundleSnap.shaSumsShortCode}` : '';
    const budgetsSuffix =
      bundleSnap.budgetsOk !== null ? `, budgets=\`${bundleSnap.budgetsOk ? 'PASS' : 'FAIL'}\`` : '';
    const smokeSuffix =
      bundleSnap.smokeIncluded !== null ? `, smoke=\`${String(bundleSnap.smokeIncluded)}\`` : '';
    lines.push(
      `- **Status**: \`${bundleSnap.ok ? 'PASS' : 'FAIL'}\` (${bDurPart}, files=\`${bundleSnap.artifactCountStr}\`${shotSuffix}${budgetsSuffix}${smokeSuffix}${shaSuffix})`,
    );
    if (bundleSnap.outDirCode !== null) {
      lines.push(`- **Bundle Dir**: ${bundleSnap.outDirCode}`);
    }
    if (bundleSnap.errors !== null && bundleSnap.errors.totalCount > 0) {
      lines.push(`- **Errors (${bundleSnap.errors.totalCount})**:`);
      for (let i = 0; i < bundleSnap.errors.items.length; i += 1) {
        lines.push(`  - ${bundleSnap.errors.items[i]!}`);
      }
      if (bundleSnap.errors.totalCount > bundleSnap.errors.items.length) {
        lines.push(
          `  - _... (+${bundleSnap.errors.totalCount - bundleSnap.errors.items.length} more error(s) omitted)_`,
        );
      }
    }
  }

  if (failuresSnap.totalCount > 0) {
    lines.push('');
    lines.push(`## Failures (${failuresSnap.totalCount})`);
    lines.push('');
    for (let i = 0; i < failuresSnap.items.length; i += 1) {
      lines.push(`- ${failuresSnap.items[i]!}`);
    }
    if (failuresSnap.totalCount > failuresSnap.items.length) {
      lines.push(
        `- _... (+${failuresSnap.totalCount - failuresSnap.items.length} more failure(s) omitted)_`,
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

async function runCli(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_CUT_FLAGS);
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
    const options = parseCutCliArgs(rawArgs, REPO_ROOT);
    if (options.help) {
      process.stdout.write(`${formatCutUsage()}\n`);
      return;
    }

    const report = await runReleaseCut(options, REPO_ROOT, abortController.signal);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatCutHumanReport(report)}\n`);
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
      const errorPayload: Record<string, unknown> = {
        ok: false,
        error: message,
        errors: [message],
      };
      if (receivedSignal !== null) {
        errorPayload['signal'] = receivedSignal;
      }
      process.stdout.write(`${JSON.stringify(errorPayload, null, 2)}\n`);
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
  void runCli();
}
