import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  resolveBrowserRunModeFlags,
  type BrowserRunModeFlags,
} from '../../src/save/browserModes';
import {
  RUN_STORAGE_KEY,
  loadRunSave,
  type StorageLike,
} from '../../src/save/storage';
import {
  attachMeasuredHzToEnvironment,
  killProcessTree,
  launchManagedChrome,
  removeDirWithRetry,
  resolvePlaytestEnvironment,
  resolveTmpRoot,
  sleep,
  type BrowserErrorEvent,
  type CdpBrowserClient,
  type CdpPage,
  type ManagedChromeHandle,
  type PlaytestEnvironmentInfo,
  type ViteServerHandle,
} from '../playtest/cdp';
import {
  configureMotionPreset,
  playRunOnPage,
  validateBattleEntries,
  validateRunPerfBudget,
  waitForAppReady,
  waitForDomSync,
  type PlaythroughSummary,
} from '../playtest/playthrough';
import {
  collectProbeTelemetry,
  installPassiveProbe,
  markGameplayReadyAndAnchor,
  readDomSnapshot,
  verifyCanvasNonBlank,
  type FramePacingSummary,
  type LongTaskSummary,
} from '../playtest/probe';
import {
  DIR_TO_KEY,
  createShadowRun,
  hashShadow,
  serializeBrowserRunModeQuery,
  stepShadow,
} from '../playtest/strategy';
import {
  DEFAULT_MAX_ARTIFACT_READ_BYTES,
  assertOptionalAbortSignal,
  findForbiddenSymlinkAncestor,
  formatUnknownError as formatSafeUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  readRegularFileSafeBounded,
  safeReadDenseArray,
  safeReadProp,
  validateCliArgv,
  validateWindowsPathSegments,
  wantsJsonFlagFromRawArgs,
} from './build';
import { verifyAndReadReleaseArchive } from './pack';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

export const DEFAULT_PREVIEW_SMOKE_PORT = 16780;
export const DEFAULT_PREVIEW_SMOKE_SEED = 42;
export const DEFAULT_PREVIEW_SMOKE_FLOORS = 5;
export const DEFAULT_PREVIEW_SMOKE_SUBPATH = '/nightcodex/v0.1.0/';
export const MIN_SCREENSHOT_BYTES = 10_000;

const PLAYTHROUGH_MAX_STEPS = 1200;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const RESPONSIVE_BREAKPOINTS: ReadonlyArray<{ readonly width: number; readonly height: number }> = [
  { width: 1024, height: 640 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
];

const MIME_TYPES_BY_EXT: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

export interface PreviewSmokeArchiveInfo {
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly archiveSha256: string;
  readonly aggregateSha256: string | null;
  readonly fileCount: number;
}

export interface ExtractVerifiedReleaseArchiveOptions {
  readonly archivePath: string;
  readonly sha256FilePath?: string | null;
  readonly tmpRoot?: string;
  readonly signal?: AbortSignal;
}

export interface ExtractedReleaseArchiveHandle extends PreviewSmokeArchiveInfo {
  readonly extractedDir: string;
  readonly cleanup: () => Promise<void>;
}

export interface PreviewSmokeOptions {
  readonly repoRoot: string;
  readonly distDir: string;
  readonly port: number;
  readonly seed: number;
  readonly floors: number;
  readonly subpath: string;
  readonly screenshotsDir: string | null;
  readonly skipDevParity: boolean;
  readonly json: boolean;
  readonly help: boolean;
  readonly archivePath?: string | null;
  readonly sha256FilePath?: string | null;
}

export interface PreviewSmokeRunOptions {
  readonly repoRoot?: string;
  readonly distDir?: string;
  readonly port: number;
  readonly seed: number;
  readonly floors: number;
  readonly subpath: string;
  readonly screenshotsDir: string | null;
  readonly skipDevParity: boolean;
  readonly json?: boolean;
  readonly help?: boolean;
  readonly archivePath?: string | null;
  readonly sha256FilePath?: string | null;
  readonly signal?: AbortSignal;
}

export type SubpathStaticFileResolution =
  | { readonly status: 200; readonly filePath: string; readonly contentType: string }
  | { readonly status: 404 };

export interface NetworkHttpError {
  readonly url: string;
  readonly status: number;
  readonly mimeType: string;
}

export interface NetworkLoadingFailure {
  readonly url: string;
  readonly errorText: string;
  readonly canceled: boolean;
}

export interface ResizeCheckpointReport {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly canvasVisible: boolean;
  readonly canvasRectWidth: number;
  readonly canvasRectHeight: number;
  readonly fitsViewport: boolean;
  readonly aspectRatioOk: boolean;
  readonly canvasNonBlank: boolean;
  readonly ready: boolean;
  readonly errorCount: number;
  readonly passed: boolean;
}

export interface PageHideSaveCheckReport {
  readonly passed: boolean;
  readonly actionKey: string;
  readonly rawPresent: boolean;
  readonly status: string;
  readonly stateHash: string | null;
  readonly expectedStateHash: string;
  readonly hashMatched: boolean;
  readonly stepsTaken: number | null;
  readonly expectedStepsTaken: number;
  readonly reason?: string;
}

export interface RootSmokeCheckReport {
  readonly ok: boolean;
  readonly url: string;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly canvasNonBlank: boolean;
  readonly emittedChunkUrls: readonly string[];
  readonly emittedChunkCount: number;
  readonly jsChunkCount: number;
  readonly cssChunkCount: number;
  readonly httpErrors: readonly NetworkHttpError[];
  readonly loadingFailures: readonly NetworkLoadingFailure[];
  readonly resizeChecks: readonly ResizeCheckpointReport[];
  readonly pagehideSave: PageHideSaveCheckReport;
  readonly unloadErrorCount: number;
  readonly errors: readonly BrowserErrorEvent[];
  readonly failureReasons: readonly string[];
}

export interface PreviewPlaythroughDigest {
  readonly runLabel: string;
  readonly url: string;
  readonly seed: number;
  readonly floors: number;
  readonly outcome: PlaythroughSummary['outcome'];
  readonly finalPhase: string;
  readonly finalStateHash: string;
  readonly browserDomDigest: string;
  readonly floorReached: number;
  readonly finalFloor: number;
  readonly stepsTaken: number;
  readonly battlesWon: number;
  readonly pactsSucceeded: number;
  readonly relicsCollected: number;
  readonly emittedChunkUrls: readonly string[];
  readonly emittedChunkCount: number;
  readonly httpErrors: readonly NetworkHttpError[];
  readonly loadingFailures: readonly NetworkLoadingFailure[];
  readonly framePacing: FramePacingSummary;
  readonly longTasks: LongTaskSummary;
  readonly perfBudgetNotes: readonly string[];
  readonly errorCount: number;
  readonly desyncErrorCount: number;
  readonly errors: readonly BrowserErrorEvent[];
  readonly desyncErrors: readonly string[];
  readonly passed: boolean;
}

export interface ScreenshotArtifactEntry {
  readonly kind: 'explore' | 'battle' | 'final';
  readonly filename: string;
  readonly filePath: string;
  readonly sourceTag: string;
  readonly bytes: number;
}

export interface ScreenshotPassReport {
  readonly passed: boolean;
  readonly timestamp: string;
  readonly outputDir: string;
  readonly files: readonly ScreenshotArtifactEntry[];
  readonly errorCount: number;
  readonly desyncErrorCount: number;
  readonly failureReasons: readonly string[];
}

export interface ParityComparisonReport {
  readonly passed: boolean;
  readonly diffs: readonly string[];
}

export interface DestroyLifecycleReport {
  readonly passed: boolean;
  readonly url: string;
  readonly mounted: boolean;
  readonly canvasNonBlankBeforeDestroy: boolean;
  readonly stageShellPresentAfterDestroy: boolean;
  readonly canvasCountAfterDestroy: number;
  readonly testRootChildCountAfterDestroy: number;
  readonly errors: readonly BrowserErrorEvent[];
  readonly failureReasons: readonly string[];
}

export interface SubpathVerificationReport {
  readonly ok: boolean;
  readonly url: string;
  readonly subpathPrefix: string;
  readonly rootAsset404Verified: boolean;
  readonly rootIndex404Verified: boolean;
  readonly canvasNonBlank: boolean;
  readonly playthrough: PreviewPlaythroughDigest;
  readonly parityVsRootPreview: ParityComparisonReport;
  readonly failureReasons: readonly string[];
}

export interface DevParityVerificationReport {
  readonly ok: boolean;
  readonly url: string;
  readonly playthrough: PreviewPlaythroughDigest;
  readonly parityVsRootPreview: ParityComparisonReport;
  readonly parityVsSubpath: ParityComparisonReport;
  readonly destroyLifecycle: DestroyLifecycleReport;
  readonly failureReasons: readonly string[];
}

export interface PreviewSmokeReport {
  readonly ok: boolean;
  readonly environment: PlaytestEnvironmentInfo;
  readonly options: {
    readonly port: number;
    readonly seed: number;
    readonly floors: number;
    readonly subpath: string;
    readonly distDir: string;
    readonly screenshotsDir: string | null;
    readonly skipDevParity: boolean;
    readonly archivePath?: string | null;
    readonly sha256FilePath?: string | null;
  };
  readonly archive?: PreviewSmokeArchiveInfo | null;
  readonly rootPreview: {
    readonly ok: boolean;
    readonly url: string;
    readonly smoke: RootSmokeCheckReport;
    readonly playthrough: PreviewPlaythroughDigest;
    readonly screenshots: ScreenshotPassReport | null;
    readonly failureReasons: readonly string[];
  };
  readonly subpath: SubpathVerificationReport;
  readonly devParitySkipped: boolean;
  readonly devParity: DevParityVerificationReport | null;
  readonly wallDurationMs: number;
  readonly failureReasons: readonly string[];
}

export interface SubpathServerHandle {
  readonly url: string;
  readonly port: number;
  stop(): Promise<void>;
}

export interface NetworkResponseRecord {
  readonly url: string;
  readonly status: number;
  readonly mimeType: string;
}

export interface CanonicalScreenshotSelection {
  readonly kind: 'explore' | 'battle' | 'final';
  readonly filename: string;
  readonly tag: string;
  readonly sourcePath: string;
}

export interface PlaythroughStageFailureInput {
  readonly stageLabel: string;
  readonly expectedAssetPrefix: string | null;
  readonly digest: PreviewPlaythroughDigest;
  readonly canvasNonBlank: boolean;
  readonly wrongPrefixAssetUrls: readonly string[];
  readonly non200AssetUrls: readonly string[];
  readonly jsChunkCount: number;
  readonly cssChunkCount: number;
}

interface NetworkTrackerSnapshot {
  readonly responses: readonly NetworkResponseRecord[];
  readonly httpErrors: readonly NetworkHttpError[];
  readonly loadingFailures: readonly NetworkLoadingFailure[];
}

interface NetworkTrackerHandle {
  getSnapshot(): NetworkTrackerSnapshot;
  stop(): Promise<void>;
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

function isSameOrSubpath(parent: string, candidate: string): boolean {
  const normParent = normalizePathForCompare(parent);
  const normCandidate = normalizePathForCompare(candidate);
  if (normParent === normCandidate) {
    return true;
  }
  const prefix = normParent.endsWith(path.sep) ? normParent : `${normParent}${path.sep}`;
  return normCandidate.startsWith(prefix);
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
        throw new Error(
          `Existing ancestor of "${inputPath}" is not a directory.`,
        );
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
          throw new Error(
            `Unresolvable symbolic link ancestor "${cursor}" of "${inputPath}".`,
          );
        }
        const msg = formatSafeUnknownError(err);
        throw new Error(
          `Unable to resolve canonical path for ancestor "${cursor}" of "${inputPath}": ${msg}`,
        );
      }

      if (missingSegments.length > 0) {
        let realStat: fs.Stats;
        try {
          realStat = fs.statSync(realAncestor);
        } catch (err: unknown) {
          const msg = formatSafeUnknownError(err);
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

function resolveStrictRealpath(targetPath: string): string {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return fs.realpathSync(targetPath);
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function isValidSubpathPrefix(subpath: unknown): subpath is string {
  if (
    typeof subpath !== 'string' ||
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

function parseStrictBoundedInt(raw: string, flagName: string, min: number, max: number): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${flagName}="${raw}" (expected integer in [${min}, ${max}]).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${flagName}="${raw}" (expected integer in [${min}, ${max}]).`);
  }
  return parsed;
}

function parseStrictNonNegSeed(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid --seed="${raw}" (expected non-negative safe integer).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid --seed="${raw}" (expected non-negative safe integer).`);
  }
  return parsed;
}

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function formatUnknownError(err: unknown): string {
  return formatSafeUnknownError(err);
}

function assertSafePreviewPath(
  raw: unknown,
  label: string,
  kindLabel: 'file path' | 'directory path',
  baseDir?: string,
): string {
  if (typeof raw !== 'string' || raw.trim().length === 0 || CONTROL_CHARS_RE.test(raw)) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(raw)}" (expected non-empty ${kindLabel} without NUL or ASCII control characters).`,
    );
  }
  const rawWinErr = validateWindowsPathSegments(raw, raw, label);
  if (rawWinErr !== null) {
    throw new Error(`Invalid ${label} "${raw}": ${rawWinErr}`);
  }
  const resolved = baseDir !== undefined ? path.resolve(baseDir, raw) : path.resolve(raw);
  const resolvedWinErr = validateWindowsPathSegments(resolved, raw, label);
  if (resolvedWinErr !== null) {
    throw new Error(`Invalid ${label} "${raw}": ${resolvedWinErr}`);
  }
  return resolved;
}

function resolveSafePreviewRepoRoot(rawRepoRoot: unknown): string {
  const resolved = assertSafePreviewPath(rawRepoRoot, 'repoRoot', 'directory path');
  const parsedRoot = path.parse(resolved).root;
  const normResolved =
    process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const normRoot =
    process.platform === 'win32' ? parsedRoot.toLowerCase() : parsedRoot;
  if (normResolved === normRoot) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

export function parsePreviewSmokeArgs(
  argv: readonly string[],
  repoRoot: string = REPO_ROOT,
): PreviewSmokeOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedRepoRoot = resolveSafePreviewRepoRoot(repoRoot);
  const distDir = path.resolve(resolvedRepoRoot, 'dist');
  let port = DEFAULT_PREVIEW_SMOKE_PORT;
  let seed = DEFAULT_PREVIEW_SMOKE_SEED;
  let floors = DEFAULT_PREVIEW_SMOKE_FLOORS;
  let subpath = DEFAULT_PREVIEW_SMOKE_SUBPATH;
  let screenshotsDir: string | null = null;
  let archivePath: string | null = null;
  let sha256FilePath: string | null = null;
  let skipDevParity = false;
  let json = false;
  let help = false;

  const consumeValue = (flagName: string, index: number): { readonly value: string; readonly nextIndex: number } => {
    const next = validatedArgv[index + 1];
    if (next === undefined) {
      throw new Error(`Option ${flagName} requires a value.`);
    }
    return { value: next, nextIndex: index + 1 };
  };

  const resolveCliPath = (
    raw: string,
    flagName: string,
    kindLabel: 'file path' | 'directory path',
  ): string => {
    if (
      raw.trim().length === 0 ||
      raw.trimStart().startsWith('-') ||
      CONTROL_CHARS_RE.test(raw)
    ) {
      throw new Error(`Option ${flagName} requires a non-empty ${kindLabel}.`);
    }
    const rawWinErr = validateWindowsPathSegments(raw, raw, flagName);
    if (rawWinErr !== null) {
      throw new Error(rawWinErr);
    }
    const resolved = path.resolve(resolvedRepoRoot, raw);
    const resolvedWinErr = validateWindowsPathSegments(resolved, raw, flagName);
    if (resolvedWinErr !== null) {
      throw new Error(resolvedWinErr);
    }
    return resolved;
  };

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--skip-dev-parity') {
      skipDevParity = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--port') {
      const { value, nextIndex } = consumeValue('--port', i);
      port = parseStrictBoundedInt(value, '--port', 1024, 65535);
      i = nextIndex;
    } else if (arg.startsWith('--port=')) {
      port = parseStrictBoundedInt(arg.slice('--port='.length), '--port', 1024, 65535);
    } else if (arg === '--seed') {
      const { value, nextIndex } = consumeValue('--seed', i);
      seed = parseStrictNonNegSeed(value);
      i = nextIndex;
    } else if (arg.startsWith('--seed=')) {
      seed = parseStrictNonNegSeed(arg.slice('--seed='.length));
    } else if (arg === '--floors') {
      const { value, nextIndex } = consumeValue('--floors', i);
      floors = parseStrictBoundedInt(value, '--floors', 1, 5);
      i = nextIndex;
    } else if (arg.startsWith('--floors=')) {
      floors = parseStrictBoundedInt(arg.slice('--floors='.length), '--floors', 1, 5);
    } else if (arg === '--subpath') {
      const { value, nextIndex } = consumeValue('--subpath', i);
      if (!isValidSubpathPrefix(value)) {
        throw new Error(
          `Invalid --subpath="${value}" (must start and end with "/", contain at least one path segment, and contain no "..").`,
        );
      }
      subpath = value;
      i = nextIndex;
    } else if (arg.startsWith('--subpath=')) {
      const value = arg.slice('--subpath='.length);
      if (!isValidSubpathPrefix(value)) {
        throw new Error(
          `Invalid --subpath="${value}" (must start and end with "/", contain at least one path segment, and contain no "..").`,
        );
      }
      subpath = value;
    } else if (arg === '--archive') {
      if (archivePath !== null) {
        throw new Error('Duplicate option --archive is not allowed.');
      }
      const { value, nextIndex } = consumeValue('--archive', i);
      archivePath = resolveCliPath(value, '--archive', 'file path');
      i = nextIndex;
    } else if (arg.startsWith('--archive=')) {
      if (archivePath !== null) {
        throw new Error('Duplicate option --archive is not allowed.');
      }
      archivePath = resolveCliPath(arg.slice('--archive='.length), '--archive', 'file path');
    } else if (arg === '--sha256-file') {
      if (sha256FilePath !== null) {
        throw new Error('Duplicate option --sha256-file is not allowed.');
      }
      const { value, nextIndex } = consumeValue('--sha256-file', i);
      sha256FilePath = resolveCliPath(value, '--sha256-file', 'file path');
      i = nextIndex;
    } else if (arg.startsWith('--sha256-file=')) {
      if (sha256FilePath !== null) {
        throw new Error('Duplicate option --sha256-file is not allowed.');
      }
      sha256FilePath = resolveCliPath(
        arg.slice('--sha256-file='.length),
        '--sha256-file',
        'file path',
      );
    } else if (arg === '--screenshots-dir') {
      const { value, nextIndex } = consumeValue('--screenshots-dir', i);
      screenshotsDir = resolveCliPath(value, '--screenshots-dir', 'directory path');
      i = nextIndex;
    } else if (arg.startsWith('--screenshots-dir=')) {
      screenshotsDir = resolveCliPath(
        arg.slice('--screenshots-dir='.length),
        '--screenshots-dir',
        'directory path',
      );
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (sha256FilePath !== null && archivePath === null) {
    throw new Error('Option --sha256-file is only valid together with --archive.');
  }

  return {
    repoRoot: resolvedRepoRoot,
    distDir,
    port,
    seed,
    floors,
    subpath,
    screenshotsDir,
    skipDevParity,
    json,
    help,
    ...(archivePath !== null ? { archivePath } : {}),
    ...(sha256FilePath !== null ? { sha256FilePath } : {}),
  };
}

const WINDOWS_RESERVED_EXTRACT_SEGMENT_RE =
  /^(?:(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(?:\.|$)|conin\$|conout\$)/i;

function validateExtractionRelPathSegments(relPosixPath: string): readonly string[] {
  if (
    relPosixPath.length === 0 ||
    relPosixPath.startsWith('/') ||
    relPosixPath.endsWith('/') ||
    relPosixPath.includes('\\') ||
    /[\x00-\x1f\x7f]/.test(relPosixPath)
  ) {
    throw new Error(`Unsafe archive extraction path "${relPosixPath}".`);
  }
  const segments = relPosixPath.split('/');
  for (const seg of segments) {
    if (
      seg.length === 0 ||
      seg === '.' ||
      seg === '..' ||
      seg.includes(':') ||
      seg.endsWith('.') ||
      seg.endsWith(' ') ||
      seg.trim() !== seg ||
      /[<>:"/\\|?*]/.test(seg) ||
      WINDOWS_RESERVED_EXTRACT_SEGMENT_RE.test(seg)
    ) {
      throw new Error(`Unsafe archive extraction segment "${seg}" in "${relPosixPath}".`);
    }
  }
  return segments;
}

function ensureSafeSubdirectory(realRootDir: string, dirSegments: readonly string[]): string {
  let cursor = realRootDir;
  for (const seg of dirSegments) {
    const nextDir = path.join(cursor, seg);
    if (!isStrictSubpath(realRootDir, nextDir)) {
      throw new Error(
        `Archive extraction directory "${nextDir}" escapes temp root "${realRootDir}".`,
      );
    }
    let existing: fs.Stats | null = null;
    try {
      existing = fs.lstatSync(nextDir);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }
    if (existing === null) {
      fs.mkdirSync(nextDir);
    } else if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(`Archive extraction refused non-directory or symlink path "${nextDir}".`);
    }
    const realNextDir = resolveStrictRealpath(nextDir);
    if (!isStrictSubpath(realRootDir, realNextDir)) {
      throw new Error(
        `Canonical archive extraction directory "${realNextDir}" escapes temp root "${realRootDir}".`,
      );
    }
    cursor = realNextDir;
  }
  return cursor;
}

export async function extractVerifiedReleaseArchiveToTempDir(
  options: ExtractVerifiedReleaseArchiveOptions,
): Promise<ExtractedReleaseArchiveHandle> {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid archive extraction options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const validatedSignal = assertOptionalAbortSignal(
    safeReadProp(rawOptions, 'signal', 'archive extraction options.signal'),
  );
  if (validatedSignal?.aborted) {
    throw new Error('Release archive extraction aborted before verification.');
  }

  const resolvedArchivePath = assertSafePreviewPath(
    safeReadProp(rawOptions, 'archivePath', 'archive extraction options.archivePath'),
    'archivePath',
    'file path',
  );
  const rawSha256FilePath: unknown = safeReadProp(
    rawOptions,
    'sha256FilePath',
    'archive extraction options.sha256FilePath',
  );
  const resolvedSha256FilePath =
    rawSha256FilePath !== undefined && rawSha256FilePath !== null
      ? assertSafePreviewPath(rawSha256FilePath, 'sha256FilePath', 'file path')
      : null;

  const rawTmpRootOpt: unknown = safeReadProp(
    rawOptions,
    'tmpRoot',
    'archive extraction options.tmpRoot',
  );
  const rawTmpRoot = rawTmpRootOpt !== undefined ? rawTmpRootOpt : resolveTmpRoot();
  const resolvedTmpRoot = assertSafePreviewPath(rawTmpRoot, 'tmpRoot', 'directory path');
  let canonicalTmpRoot: string;
  try {
    canonicalTmpRoot = resolveCanonicalThroughExistingAncestor(resolvedTmpRoot);
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`Invalid tmpRoot "${resolvedTmpRoot}": ${msg}`);
  }
  let canonicalTmpStat: fs.Stats | null = null;
  try {
    canonicalTmpStat = fs.statSync(canonicalTmpRoot);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      const msg = formatUnknownError(err);
      throw new Error(`Invalid tmpRoot "${resolvedTmpRoot}": ${msg}`);
    }
  }
  if (canonicalTmpStat !== null && !canonicalTmpStat.isDirectory()) {
    throw new Error(
      `Invalid tmpRoot "${resolvedTmpRoot}": path already exists and is not a directory.`,
    );
  }

  const { report: verifyRes, parsedArchive } = verifyAndReadReleaseArchive({
    archivePath: resolvedArchivePath,
    sha256FilePath: resolvedSha256FilePath,
  });
  if (!verifyRes.ok) {
    const details =
      verifyRes.errors.length > 0
        ? verifyRes.errors.map((e) => `  - ${e}`).join('\n')
        : '  - Unknown release archive verification error.';
    throw new Error(
      `Release archive verification failed for "${verifyRes.archivePath}":\n${details}`,
    );
  }
  if (
    parsedArchive === null ||
    parsedArchive.files.length === 0 ||
    parsedArchive.files.length !== verifyRes.fileCount
  ) {
    throw new Error(
      `Release archive "${verifyRes.archivePath}" parsed file count (${parsedArchive === null ? 0 : parsedArchive.files.length}) did not match verified count (${verifyRes.fileCount}).`,
    );
  }

  if (validatedSignal?.aborted) {
    throw new Error('Release archive extraction aborted after verification.');
  }

  const validatedDirSegments: readonly (readonly string[])[] = parsedArchive.directories.map((dirPath) => {
    const trimmed = dirPath.endsWith('/') ? dirPath.slice(0, -1) : dirPath;
    return validateExtractionRelPathSegments(trimmed);
  });
  const validatedFileEntries = parsedArchive.files.map((entry) => ({
    entry,
    segments: validateExtractionRelPathSegments(entry.path),
  }));

  if (validatedSignal?.aborted) {
    throw new Error('Release archive extraction aborted before creating temp directory.');
  }

  fs.mkdirSync(canonicalTmpRoot, { recursive: true });
  const extractedDir = fs.mkdtempSync(path.join(canonicalTmpRoot, 'nightcodex-smoke-archive-'));
  let cleanupTarget = extractedDir;
  let realExtractedDir: string;

  try {
    const rootStat = fs.lstatSync(extractedDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`Temp extraction root "${extractedDir}" is not a regular directory.`);
    }
    realExtractedDir = resolveStrictRealpath(extractedDir);
    cleanupTarget = realExtractedDir;

    for (const dirSegments of validatedDirSegments) {
      if (validatedSignal?.aborted) {
        throw new Error('Release archive extraction aborted during directory creation.');
      }
      ensureSafeSubdirectory(realExtractedDir, dirSegments);
    }

    for (const { entry, segments } of validatedFileEntries) {
      if (validatedSignal?.aborted) {
        throw new Error('Release archive extraction aborted during file extraction.');
      }
      const parentSegments = segments.slice(0, -1);
      const fileName = segments[segments.length - 1];
      if (fileName === undefined) {
        throw new Error(`Invalid archive entry path "${entry.path}".`);
      }
      const parentDir =
        parentSegments.length > 0
          ? ensureSafeSubdirectory(realExtractedDir, parentSegments)
          : realExtractedDir;
      const destPath = path.join(parentDir, fileName);
      if (!isStrictSubpath(realExtractedDir, destPath)) {
        throw new Error(
          `Archive extraction target "${destPath}" escapes temp root "${realExtractedDir}".`,
        );
      }
      fs.writeFileSync(destPath, entry.content, { flag: 'wx' });
      const writtenStat = fs.lstatSync(destPath);
      if (writtenStat.isSymbolicLink() || !writtenStat.isFile()) {
        throw new Error(`Extracted archive target "${destPath}" is not a regular file.`);
      }
      if (writtenStat.size !== entry.content.byteLength) {
        throw new Error(
          `Extracted archive file "${entry.path}" size mismatch (expected ${entry.content.byteLength}B, wrote ${writtenStat.size}B).`,
        );
      }
      const realDestPath = resolveStrictRealpath(destPath);
      if (!isStrictSubpath(realExtractedDir, realDestPath)) {
        throw new Error(
          `Canonical extracted archive target "${realDestPath}" escapes temp root "${realExtractedDir}".`,
        );
      }
    }

    if (validatedSignal?.aborted) {
      throw new Error('Release archive extraction aborted after file extraction.');
    }
  } catch (err: unknown) {
    try {
      await removeDirWithRetry(cleanupTarget);
    } catch {
      // Preserve the primary extraction or abort error.
    }
    throw err;
  }

  let cleanupPromise: Promise<void> | null = null;
  const cleanup = (): Promise<void> => {
    if (cleanupPromise === null) {
      cleanupPromise = removeDirWithRetry(cleanupTarget);
    }
    return cleanupPromise;
  };

  return {
    extractedDir: realExtractedDir,
    archivePath: verifyRes.archivePath,
    sha256FilePath: verifyRes.sha256FilePath,
    archiveSha256: verifyRes.archiveSha256,
    aggregateSha256: verifyRes.aggregateSha256,
    fileCount: verifyRes.fileCount,
    cleanup,
  };
}

function resolveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES_BY_EXT[ext] ?? 'application/octet-stream';
}

function canonicalizeSubpathPrefix(subpathPrefix: string): string {
  return new URL(subpathPrefix, 'http://127.0.0.1').pathname;
}

function stripSubpathPrefix(requestPathname: string, subpathPrefix: string): string | null {
  if (!requestPathname.startsWith('/') || /%2f|%5c/i.test(requestPathname)) {
    return null;
  }
  if (requestPathname.startsWith(subpathPrefix)) {
    return requestPathname.slice(subpathPrefix.length);
  }
  const canonicalPrefix = canonicalizeSubpathPrefix(subpathPrefix);
  if (requestPathname.startsWith(canonicalPrefix)) {
    return requestPathname.slice(canonicalPrefix.length);
  }

  // Case-insensitive percent-encoded segment matching (e.g. /app/caf%c3%a9/ vs /app/café/)
  let decodedPrefixSegments: string[];
  try {
    decodedPrefixSegments = subpathPrefix
      .slice(1, -1)
      .split('/')
      .map((seg) => decodeURIComponent(seg));
  } catch {
    return null;
  }
  const reqSegments = requestPathname.slice(1).split('/');
  // Trailing slash after prefix requires at least prefixSegments.length + 1 entries
  if (reqSegments.length < decodedPrefixSegments.length + 1) {
    return null;
  }
  for (let i = 0; i < decodedPrefixSegments.length; i += 1) {
    const rawSeg = reqSegments[i];
    if (rawSeg === undefined || rawSeg.length === 0 || rawSeg === '.' || rawSeg === '..') {
      return null;
    }
    let decodedSeg: string;
    try {
      decodedSeg = decodeURIComponent(rawSeg);
    } catch {
      return null;
    }
    if (decodedSeg !== decodedPrefixSegments[i]) {
      return null;
    }
  }
  return reqSegments.slice(decodedPrefixSegments.length).join('/');
}

export function resolveSubpathStaticFile(
  distDir: string,
  subpathPrefix: string,
  requestPathname: string,
): SubpathStaticFileResolution {
  if (
    typeof distDir !== 'string' ||
    distDir.trim().length === 0 ||
    CONTROL_CHARS_RE.test(distDir) ||
    validateWindowsPathSegments(distDir, distDir, 'distDir') !== null ||
    !isValidSubpathPrefix(subpathPrefix) ||
    typeof requestPathname !== 'string' ||
    requestPathname.includes('\0') ||
    requestPathname.includes('\\') ||
    requestPathname.includes('?') ||
    requestPathname.includes('#')
  ) {
    return { status: 404 };
  }

  const rawRelPath = stripSubpathPrefix(requestPathname, subpathPrefix);
  if (rawRelPath === null) {
    return { status: 404 };
  }
  if (/%2f|%5c/i.test(rawRelPath)) {
    return { status: 404 };
  }

  let decodedRelPath: string;
  try {
    decodedRelPath = decodeURIComponent(rawRelPath);
  } catch {
    return { status: 404 };
  }

  if (
    decodedRelPath.includes('\0') ||
    decodedRelPath.includes('\\') ||
    decodedRelPath.includes('?') ||
    decodedRelPath.includes('#')
  ) {
    return { status: 404 };
  }

  if (rawRelPath.length > 0) {
    for (const seg of rawRelPath.split('/')) {
      if (seg.length === 0 || seg === '.' || seg === '..') {
        return { status: 404 };
      }
    }
  }

  const segments: readonly string[] =
    decodedRelPath.length === 0 ? ['index.html'] : decodedRelPath.split('/');

  for (const seg of segments) {
    if (
      seg.length === 0 ||
      seg === '.' ||
      seg === '..' ||
      seg.startsWith('.') ||
      seg.endsWith('.') ||
      seg.endsWith(' ') ||
      seg.trim() !== seg ||
      seg.includes(':') ||
      /[<>:"/\\|?*]/.test(seg) ||
      WINDOWS_RESERVED_EXTRACT_SEGMENT_RE.test(seg) ||
      CONTROL_CHARS_RE.test(seg)
    ) {
      return { status: 404 };
    }
  }

  const resolvedDistDir = path.resolve(distDir);
  if (validateWindowsPathSegments(resolvedDistDir, distDir, 'distDir') !== null) {
    return { status: 404 };
  }
  if (findForbiddenSymlinkAncestor(resolvedDistDir).kind !== 'ok') {
    return { status: 404 };
  }
  let distLstat: fs.Stats;
  try {
    distLstat = fs.lstatSync(resolvedDistDir);
  } catch {
    return { status: 404 };
  }
  if (distLstat.isSymbolicLink() || !distLstat.isDirectory()) {
    return { status: 404 };
  }

  let realDistDir: string;
  try {
    realDistDir = resolveStrictRealpath(resolvedDistDir);
  } catch {
    return { status: 404 };
  }

  let cursor = resolvedDistDir;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === undefined) {
      return { status: 404 };
    }
    cursor = path.join(cursor, seg);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cursor);
    } catch {
      return { status: 404 };
    }
    if (st.isSymbolicLink()) {
      return { status: 404 };
    }
    const isLast = i === segments.length - 1;
    if (isLast) {
      if (!st.isFile()) {
        return { status: 404 };
      }
    } else if (!st.isDirectory()) {
      return { status: 404 };
    }
  }

  let realFilePath: string;
  try {
    realFilePath = resolveStrictRealpath(cursor);
  } catch {
    return { status: 404 };
  }

  if (!isStrictSubpath(realDistDir, realFilePath)) {
    return { status: 404 };
  }

  // Enforce exact filename casing & long-name parity (rejects Windows case-insensitive hits & 8.3 aliases).
  const actualRelPosix = path.relative(realDistDir, realFilePath).split(path.sep).join('/');
  if (actualRelPosix !== segments.join('/')) {
    return { status: 404 };
  }

  return {
    status: 200,
    filePath: realFilePath,
    contentType: resolveMimeType(realFilePath),
  };
}

export function comparePreviewPlaythroughParity(
  baseline: Pick<
    PreviewPlaythroughDigest,
    | 'finalStateHash'
    | 'browserDomDigest'
    | 'outcome'
    | 'floorReached'
    | 'finalFloor'
    | 'stepsTaken'
    | 'battlesWon'
    | 'pactsSucceeded'
    | 'relicsCollected'
  >,
  candidate: Pick<
    PreviewPlaythroughDigest,
    | 'finalStateHash'
    | 'browserDomDigest'
    | 'outcome'
    | 'floorReached'
    | 'finalFloor'
    | 'stepsTaken'
    | 'battlesWon'
    | 'pactsSucceeded'
    | 'relicsCollected'
  >,
): ParityComparisonReport {
  if (!isPlainObject(baseline) || !isPlainObject(candidate)) {
    throw new Error(
      `Invalid parity comparison inputs (baseline="${formatUntrustedValue(baseline)}", candidate="${formatUntrustedValue(candidate)}"; expected plain objects).`,
    );
  }
  const diffs: string[] = [];
  const parityKeys = [
    'finalStateHash',
    'browserDomDigest',
    'outcome',
    'floorReached',
    'finalFloor',
    'stepsTaken',
    'battlesWon',
    'pactsSucceeded',
    'relicsCollected',
  ] as const;
  for (const key of parityKeys) {
    const a: unknown = safeReadProp(baseline, key, `baseline.${key}`);
    const b: unknown = safeReadProp(candidate, key, `candidate.${key}`);
    if (a !== b) {
      diffs.push(`${key}: ${formatUntrustedValue(a)} !== ${formatUntrustedValue(b)}`);
    }
  }
  return {
    passed: diffs.length === 0,
    diffs,
  };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  const validatedSignal = assertOptionalAbortSignal(signal);
  if (validatedSignal?.aborted) {
    return Promise.reject(new Error('Aborted during sleep.'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('Aborted during sleep.'));
    };
    const timer = setTimeout(() => {
      if (validatedSignal !== undefined) {
        try {
          validatedSignal.removeEventListener('abort', onAbort);
        } catch {
          // Ignore teardown listener removal errors on custom AbortSignal implementations.
        }
      }
      resolve();
    }, ms);
    if (validatedSignal !== undefined) {
      try {
        validatedSignal.addEventListener('abort', onAbort, { once: true });
      } catch (err: unknown) {
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

async function assertPortAvailable(port: number): Promise<void> {
  // Bind exclusive listener first so busy ports fail immediately (<1ms) without waiting on connect timeout.
  await new Promise<void>((resolve, reject) => {
    const probeServer = net.createServer();
    probeServer.once('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? 'UNKNOWN';
      const detail = code === 'EACCES' ? 'forbidden/inaccessible' : 'already in use';
      reject(
        Object.assign(
          new Error(
            `Port ${port} on 127.0.0.1 is ${detail} (${code}); refusing to attach to an existing server.`,
          ),
          { code },
        ),
      );
    });
    probeServer.once('listening', () => {
      probeServer.close((closeErr) => {
        if (closeErr !== undefined) {
          reject(closeErr);
        } else {
          resolve();
        }
      });
    });
    probeServer.listen({ host: '127.0.0.1', port, exclusive: true });
  });

  // Secondary fast loopback connect probe catches non-exclusive/dual-stack listeners on Windows.
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const done = (err?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      sock.removeAllListeners();
      // Keep a no-op error listener so teardown errors after destroy() never become uncaught.
      sock.on('error', () => {});
      sock.destroy();
      if (err !== undefined) {
        reject(err);
      } else {
        resolve();
      }
    };
    sock.setTimeout(50);
    sock.once('connect', () => {
      done(
        new Error(
          `Port ${port} on 127.0.0.1 is already responding; refusing to attach to an existing server.`,
        ),
      );
    });
    sock.once('timeout', () => {
      done();
    });
    sock.once('error', () => {
      done();
    });
  });
}

export async function waitForPortFree(
  port: number,
  timeoutMs = 5000,
  signal?: AbortSignal,
): Promise<void> {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid port "${formatUntrustedValue(port)}" (expected integer in [1, 65535]).`,
    );
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new Error(
      `Invalid timeoutMs "${formatUntrustedValue(timeoutMs)}" (expected finite number >= 0).`,
    );
  }
  const validatedSignal = assertOptionalAbortSignal(signal);
  const deadline = performance.now() + timeoutMs;
  let lastError: Error | null = null;
  do {
    if (validatedSignal?.aborted) {
      throw new Error(`Aborted while waiting for port ${port} on 127.0.0.1 to become free.`);
    }
    try {
      await assertPortAvailable(port);
      return;
    } catch (err: unknown) {
      const normalizedErr = err instanceof Error ? err : new Error(formatUntrustedValue(err));
      const code = (err as { readonly code?: unknown } | null)?.code;
      if (
        code === 'EACCES' ||
        code === 'EADDRNOTAVAIL' ||
        code === 'EINVAL' ||
        code === 'ERR_SOCKET_BAD_PORT'
      ) {
        throw normalizedErr;
      }
      lastError = normalizedErr;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        break;
      }
      try {
        await sleepAbortable(Math.min(100, remaining), validatedSignal);
      } catch (sleepErr: unknown) {
        if (validatedSignal?.aborted) {
          throw new Error(`Aborted while waiting for port ${port} on 127.0.0.1 to become free.`);
        }
        throw sleepErr;
      }
    }
  } while (performance.now() < deadline);
  if (validatedSignal?.aborted) {
    throw new Error(`Aborted while waiting for port ${port} on 127.0.0.1 to become free.`);
  }
  throw lastError ?? new Error(`Port ${port} on 127.0.0.1 remained busy after ${timeoutMs}ms.`);
}

export function createPreviewReadyLineDetector(port: number): {
  readonly pushChunk: (chunk: Buffer) => boolean;
  readonly isReady: () => boolean;
} {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid port "${formatUntrustedValue(port)}" (expected integer in [1, 65535]).`,
    );
  }
  const decoder = new StringDecoder('utf8');
  const localPortPattern = new RegExp(`Local:\\s+http://[^\\s]*:${port}(?:/|\\s)`);
  const loopbackPortPattern = new RegExp(`127\\.0\\.0\\.1:${port}(?:/|\\s)`);
  let cleanAcc = '';
  let pendingAnsi = '';
  let ready = false;

  const pushChunk = (chunk: Buffer): boolean => {
    if (ready) {
      return true;
    }
    const combined = pendingAnsi + decoder.write(chunk);
    const trailingAnsiMatch = /\x1b(?:\[[0-9;]*)?$/.exec(combined);
    let completePart: string;
    if (trailingAnsiMatch !== null && trailingAnsiMatch[0].length <= 64) {
      completePart = combined.slice(0, trailingAnsiMatch.index);
      pendingAnsi = trailingAnsiMatch[0];
    } else {
      completePart = combined;
      pendingAnsi = '';
    }
    cleanAcc += stripAnsi(completePart);
    if (loopbackPortPattern.test(cleanAcc) || localPortPattern.test(cleanAcc)) {
      ready = true;
    }
    if (cleanAcc.length > 8192) {
      cleanAcc = cleanAcc.slice(-4096);
    }
    return ready;
  };

  return {
    pushChunk,
    isReady: () => ready,
  };
}

async function startViteCliServer(
  rawOptions: unknown,
  kind: 'preview' | 'dev',
): Promise<ViteServerHandle> {
  const label = kind === 'preview' ? 'Vite preview' : 'Vite dev';
  const optsLabel = `${label} server options`;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid ${optsLabel} "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const rawTimeoutOpt: unknown = safeReadProp(rawOptions, 'timeoutMs', `${optsLabel}.timeoutMs`);
  const timeoutMs = rawTimeoutOpt === undefined ? 20000 : rawTimeoutOpt;
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      `Invalid timeoutMs "${formatUntrustedValue(timeoutMs)}" (expected positive finite number).`,
    );
  }
  const rawPort: unknown = safeReadProp(rawOptions, 'port', `${optsLabel}.port`);
  if (
    typeof rawPort !== 'number' ||
    !Number.isSafeInteger(rawPort) ||
    rawPort < 1024 ||
    rawPort > 65535
  ) {
    throw new Error(
      `Invalid port "${formatUntrustedValue(rawPort)}" (expected integer in [1024, 65535]).`,
    );
  }
  const port = rawPort;
  const rawPortWaitTimeoutOpt: unknown = safeReadProp(
    rawOptions,
    'portWaitTimeoutMs',
    `${optsLabel}.portWaitTimeoutMs`,
  );
  let portWaitTimeoutMs = 0;
  if (rawPortWaitTimeoutOpt !== undefined) {
    if (
      typeof rawPortWaitTimeoutOpt !== 'number' ||
      !Number.isFinite(rawPortWaitTimeoutOpt) ||
      rawPortWaitTimeoutOpt < 0
    ) {
      throw new Error(
        `Invalid portWaitTimeoutMs "${formatUntrustedValue(rawPortWaitTimeoutOpt)}" (expected non-negative finite number).`,
      );
    }
    portWaitTimeoutMs = rawPortWaitTimeoutOpt;
  }
  const validatedSignal = assertOptionalAbortSignal(
    safeReadProp(rawOptions, 'signal', `${optsLabel}.signal`),
  );
  const resolvedRepoRoot = resolveSafePreviewRepoRoot(
    safeReadProp(rawOptions, 'repoRoot', `${optsLabel}.repoRoot`),
  );
  const resolvedDistDir =
    kind === 'preview'
      ? assertSafePreviewPath(
          safeReadProp(rawOptions, 'distDir', `${optsLabel}.distDir`),
          'distDir',
          'directory path',
          resolvedRepoRoot,
        )
      : undefined;
  if (resolvedDistDir !== undefined) {
    const distAncestorCheck = findForbiddenSymlinkAncestor(resolvedDistDir);
    if (distAncestorCheck.kind === 'symlink') {
      throw new Error(
        `Invalid distDir "${resolvedDistDir}": traverses forbidden symlink ancestor "${distAncestorCheck.ancestor}".`,
      );
    }
    if (distAncestorCheck.kind === 'error') {
      throw new Error(
        `Invalid distDir "${resolvedDistDir}": failed to inspect ancestor "${distAncestorCheck.ancestor}": ${distAncestorCheck.message}`,
      );
    }
    let distDirStat: fs.Stats;
    try {
      distDirStat = fs.lstatSync(resolvedDistDir);
    } catch (err: unknown) {
      const msg = formatSafeUnknownError(err);
      throw new Error(`Invalid distDir "${resolvedDistDir}": cannot be inspected (${msg}).`);
    }
    if (distDirStat.isSymbolicLink() || !distDirStat.isDirectory()) {
      throw new Error(
        `Invalid distDir "${resolvedDistDir}": must be a regular directory (symlinks are forbidden).`,
      );
    }
  }
  const viteBin = path.resolve(resolvedRepoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) {
    throw new Error(`Vite binary not found at "${viteBin}".`);
  }
  if (validatedSignal?.aborted) {
    throw new Error(`${label} startup aborted before spawn.`);
  }

  await waitForPortFree(port, portWaitTimeoutMs, validatedSignal);

  if (validatedSignal?.aborted) {
    throw new Error(`${label} startup aborted after port availability check.`);
  }

  const defaultDistDir = path.resolve(resolvedRepoRoot, 'dist');
  const args = [
    viteBin,
    ...(kind === 'preview' ? ['preview'] : []),
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--strictPort',
    '--bypass-lock',
    ...(kind === 'preview' &&
    resolvedDistDir !== undefined &&
    !pathsEqual(resolvedDistDir, defaultDistDir)
      ? ['--outDir', resolvedDistDir]
      : []),
  ];

  const logs: string[] = [];
  const readyDetector = createPreviewReadyLineDetector(port);
  let readyLineSeen = false;

  // Bridge external signal through a native AbortController BEFORE spawning so a throwing
  // addEventListener cannot leak a spawned child process and AbortSignal.any never receives
  // a non-native duck-typed AbortSignal.
  const localAbort = new AbortController();
  const onExternalAbort = (): void => {
    localAbort.abort();
  };
  let signalSubscribed = false;
  if (validatedSignal !== undefined) {
    if (validatedSignal.aborted) {
      localAbort.abort();
    } else {
      validatedSignal.addEventListener('abort', onExternalAbort, { once: true });
      signalSubscribed = true;
    }
  }

  const cleanupSignalSubscription = (): void => {
    if (signalSubscribed && validatedSignal !== undefined) {
      signalSubscribed = false;
      try {
        validatedSignal.removeEventListener('abort', onExternalAbort);
      } catch {
        // Ignore teardown listener removal errors on custom AbortSignal implementations.
      }
    }
  };

  if (validatedSignal?.aborted || localAbort.signal.aborted) {
    cleanupSignalSubscription();
    throw new Error(`${label} startup aborted before spawn.`);
  }

  let child: ChildProcess;
  try {
    child = spawn(process.execPath, args, {
      cwd: resolvedRepoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (err) {
    cleanupSignalSubscription();
    throw err;
  }

  const spawnState: { error: Error | null } = { error: null };
  child.once('error', (err) => {
    spawnState.error = err;
  });

  const collectLog = (chunk: Buffer, isStdout: boolean): void => {
    const text = chunk.toString('utf8');
    logs.push(text);
    if (logs.length > 40) {
      logs.shift();
    }
    if (isStdout && !readyLineSeen) {
      readyLineSeen = readyDetector.pushChunk(chunk);
    }
  };
  child.stdout?.on('data', (chunk: Buffer) => collectLog(chunk, true));
  child.stderr?.on('data', (chunk: Buffer) => collectLog(chunk, false));

  let exitedEarly = false;
  let exitCode: number | null = null;
  child.once('exit', (code) => {
    exitedEarly = true;
    exitCode = code;
  });

  const url = `http://127.0.0.1:${port}`;
  let stopPromise: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopPromise === null) {
      stopPromise = killProcessTree(child);
    }
    return stopPromise;
  };

  try {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (validatedSignal?.aborted || localAbort.signal.aborted) {
        throw new Error(`${label} startup aborted on port ${port}.`);
      }
      if (spawnState.error !== null) {
        throw new Error(`Failed to spawn ${label} on port ${port}: ${spawnState.error.message}`);
      }
      if (exitedEarly || child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `${label} exited early with code ${String(exitCode ?? child.exitCode)} on port ${port}.\n${logs.join('')}`,
        );
      }
      if (readyLineSeen) {
        try {
          const fetchSignal =
            validatedSignal !== undefined
              ? AbortSignal.any([AbortSignal.timeout(1000), localAbort.signal])
              : AbortSignal.timeout(1000);
          const res = await fetch(`${url}/`, { signal: fetchSignal });
          const resOk = res.ok;
          await res.body?.cancel().catch(() => {});
          if (
            resOk &&
            !exitedEarly &&
            child.exitCode === null &&
            child.signalCode === null &&
            !validatedSignal?.aborted &&
            !localAbort.signal.aborted
          ) {
            return {
              url,
              port,
              pid: child.pid,
              stop,
            };
          }
        } catch {
          if (validatedSignal?.aborted || localAbort.signal.aborted) {
            throw new Error(`${label} startup aborted on port ${port}.`);
          }
          // Server socket still binding after printing banner.
        }
      }
      await sleep(100);
    }

    throw new Error(`Timed out waiting for ${label} on ${url} after ${timeoutMs}ms.\n${logs.join('')}`);
  } catch (err) {
    try {
      await stop();
    } catch {
      // Preserve startup error.
    }
    throw err;
  } finally {
    cleanupSignalSubscription();
  }
}

export async function startVitePreviewServer(options: {
  readonly repoRoot: string;
  readonly distDir: string;
  readonly port: number;
  readonly timeoutMs?: number;
  readonly portWaitTimeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<ViteServerHandle> {
  return startViteCliServer(options, 'preview');
}

export async function startViteDevServer(options: {
  readonly repoRoot: string;
  readonly port: number;
  readonly timeoutMs?: number;
  readonly portWaitTimeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<ViteServerHandle> {
  return startViteCliServer(options, 'dev');
}

export async function startSubpathStaticServer(options: {
  readonly distDir: string;
  readonly subpathPrefix: string;
  readonly port: number;
  readonly portWaitTimeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<SubpathServerHandle> {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid subpath static server options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const resolvedDistDir = assertSafePreviewPath(
    safeReadProp(rawOptions, 'distDir', 'subpath static server options.distDir'),
    'distDir',
    'directory path',
  );
  const rawPort: unknown = safeReadProp(rawOptions, 'port', 'subpath static server options.port');
  if (typeof rawPort !== 'number' || !Number.isSafeInteger(rawPort) || rawPort < 1024 || rawPort > 65535) {
    throw new Error(
      `Invalid port "${formatUntrustedValue(rawPort)}" (expected integer in [1024, 65535]).`,
    );
  }
  const validatedPort = rawPort;
  const rawSubpathPrefix: unknown = safeReadProp(
    rawOptions,
    'subpathPrefix',
    'subpath static server options.subpathPrefix',
  );
  if (typeof rawSubpathPrefix !== 'string' || !isValidSubpathPrefix(rawSubpathPrefix)) {
    throw new Error(
      `Invalid subpath "${formatUntrustedValue(rawSubpathPrefix)}" (must start and end with "/", contain at least one path segment, and contain no "..").`,
    );
  }
  const validatedSubpathPrefix = rawSubpathPrefix;
  const rawPortWaitTimeoutOpt: unknown = safeReadProp(
    rawOptions,
    'portWaitTimeoutMs',
    'subpath static server options.portWaitTimeoutMs',
  );
  let rawPortWaitTimeoutMs = 0;
  if (rawPortWaitTimeoutOpt !== undefined) {
    if (
      typeof rawPortWaitTimeoutOpt !== 'number' ||
      !Number.isFinite(rawPortWaitTimeoutOpt) ||
      rawPortWaitTimeoutOpt < 0
    ) {
      throw new Error(
        `Invalid portWaitTimeoutMs "${formatUntrustedValue(rawPortWaitTimeoutOpt)}" (expected non-negative finite number).`,
      );
    }
    rawPortWaitTimeoutMs = rawPortWaitTimeoutOpt;
  }
  const validatedSignal = assertOptionalAbortSignal(
    safeReadProp(rawOptions, 'signal', 'subpath static server options.signal'),
  );
  if (validatedSignal?.aborted) {
    throw new Error('Subpath static server startup aborted before bind.');
  }
  const distAncestorCheck = findForbiddenSymlinkAncestor(resolvedDistDir);
  if (distAncestorCheck.kind === 'symlink') {
    throw new Error(
      `Invalid distDir "${resolvedDistDir}": traverses forbidden symlink ancestor "${distAncestorCheck.ancestor}".`,
    );
  }
  if (distAncestorCheck.kind === 'error') {
    throw new Error(
      `Invalid distDir "${resolvedDistDir}": failed to inspect ancestor "${distAncestorCheck.ancestor}": ${distAncestorCheck.message}`,
    );
  }
  let distDirStat: fs.Stats;
  try {
    distDirStat = fs.lstatSync(resolvedDistDir);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    throw new Error(`Invalid distDir "${resolvedDistDir}": cannot be inspected (${msg}).`);
  }
  if (distDirStat.isSymbolicLink() || !distDirStat.isDirectory()) {
    throw new Error(
      `Invalid distDir "${resolvedDistDir}": must be a regular directory (symlinks are forbidden).`,
    );
  }
  await waitForPortFree(validatedPort, rawPortWaitTimeoutMs, validatedSignal);
  if (validatedSignal?.aborted) {
    throw new Error('Subpath static server startup aborted after port check.');
  }

  const canonicalSubpath = canonicalizeSubpathPrefix(validatedSubpathPrefix);

  const server = http.createServer((req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Method Not Allowed');
      return;
    }

    const rawUrl = req.url ?? '/';
    const rawPathname = rawUrl.split('?', 1)[0]?.split('#', 1)[0] ?? '/';
    const resolved = resolveSubpathStaticFile(resolvedDistDir, validatedSubpathPrefix, rawPathname);
    if (resolved.status !== 200) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not Found');
      return;
    }

    const readRes = readRegularFileSafeBounded({
      filePath: resolved.filePath,
      maxBytes: DEFAULT_MAX_ARTIFACT_READ_BYTES,
      minBytes: 0,
      label: `static asset "${rawPathname}"`,
    });
    if (!readRes.ok) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': resolved.contentType,
      'Content-Length': String(readRes.buffer.byteLength),
      'Cache-Control': 'no-store',
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(readRes.buffer);
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host: '127.0.0.1', port: validatedPort, exclusive: true });
  });

  let stopPromise: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopPromise === null) {
      stopPromise = new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
    }
    return stopPromise;
  };

  if (validatedSignal?.aborted) {
    await stop();
    throw new Error('Subpath static server startup aborted during bind.');
  }

  return {
    url: `http://127.0.0.1:${validatedPort}${canonicalSubpath}`,
    port: validatedPort,
    stop,
  };
}

async function attachNetworkTracker(page: CdpPage): Promise<NetworkTrackerHandle> {
  await page.send('Network.enable');
  const requestUrls = new Map<string, string>();
  const responses: NetworkResponseRecord[] = [];
  const httpErrors: NetworkHttpError[] = [];
  const loadingFailures: NetworkLoadingFailure[] = [];

  const unsubReq = page.on('Network.requestWillBeSent', (params) => {
    const requestId = typeof params.requestId === 'string' ? params.requestId : '';
    const request = params.request as { readonly url?: string } | undefined;
    const url = typeof request?.url === 'string' ? request.url : '';
    if (requestId.length > 0 && url.length > 0) {
      requestUrls.set(requestId, url);
    }
  });

  const unsubRes = page.on('Network.responseReceived', (params) => {
    const response = params.response as
      | { readonly url?: string; readonly status?: number; readonly mimeType?: string }
      | undefined;
    const url = typeof response?.url === 'string' ? response.url : '';
    const status = typeof response?.status === 'number' ? response.status : 0;
    const mimeType = typeof response?.mimeType === 'string' ? response.mimeType : '';
    responses.push({ url, status, mimeType });
    if (status >= 400) {
      httpErrors.push({ url, status, mimeType });
    }
  });

  const unsubFail = page.on('Network.loadingFailed', (params) => {
    const requestId = typeof params.requestId === 'string' ? params.requestId : '';
    const url = requestUrls.get(requestId) ?? requestId;
    const errorText = typeof params.errorText === 'string' ? params.errorText : 'loadingFailed';
    const canceled = params.canceled === true;
    loadingFailures.push({ url, errorText, canceled });
  });

  let stopped = false;
  return {
    getSnapshot(): NetworkTrackerSnapshot {
      return {
        responses: [...responses],
        httpErrors: [...httpErrors],
        loadingFailures: [...loadingFailures],
      };
    },
    async stop(): Promise<void> {
      if (stopped) {
        return;
      }
      stopped = true;
      unsubReq();
      unsubRes();
      unsubFail();
      try {
        await page.send('Network.disable');
      } catch {
        // Ignore if page/socket already closed.
      }
    },
  };
}

function normalizePercentEncodingCase(value: string): string {
  return value.replace(/%[0-9a-f]{2}/gi, (match) => match.toUpperCase());
}

export function extractAssetChunkUrls(
  responses: readonly NetworkResponseRecord[],
  expectedAssetUrlPrefix: string,
): {
  readonly allAssetUrls: readonly string[];
  readonly jsChunkUrls: readonly string[];
  readonly cssChunkUrls: readonly string[];
  readonly wrongPrefixAssetUrls: readonly string[];
  readonly non200AssetUrls: readonly string[];
} {
  const rawPrefix: unknown = expectedAssetUrlPrefix;
  if (typeof rawPrefix !== 'string') {
    throw new Error(
      `Invalid expectedAssetUrlPrefix "${formatUntrustedValue(rawPrefix)}" (expected string).`,
    );
  }
  const rawResponsesEntries = safeReadDenseArray(responses, 'responses');
  const validatedResponses: NetworkResponseRecord[] = [];
  for (let i = 0; i < rawResponsesEntries.length; i += 1) {
    const item: unknown = rawResponsesEntries[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid responses[${i}] "${formatUntrustedValue(item)}" (expected plain object).`,
      );
    }
    const url = safeReadProp(item, 'url', `responses[${i}].url`);
    const status = safeReadProp(item, 'status', `responses[${i}].status`);
    const mimeType = safeReadProp(item, 'mimeType', `responses[${i}].mimeType`);
    if (typeof url !== 'string') {
      throw new Error(
        `Invalid responses[${i}].url "${formatUntrustedValue(url)}" (expected string).`,
      );
    }
    if (typeof status !== 'number' || !Number.isFinite(status)) {
      throw new Error(
        `Invalid responses[${i}].status "${formatUntrustedValue(status)}" (expected finite number).`,
      );
    }
    if (typeof mimeType !== 'string') {
      throw new Error(
        `Invalid responses[${i}].mimeType "${formatUntrustedValue(mimeType)}" (expected string).`,
      );
    }
    validatedResponses.push({ url, status, mimeType });
  }

  let expectedOrigin: string | null = null;
  let normalizedExpectedPrefix = normalizePercentEncodingCase(rawPrefix);
  try {
    const expParsed = new URL(rawPrefix);
    expectedOrigin = expParsed.origin;
    normalizedExpectedPrefix = normalizePercentEncodingCase(`${expParsed.origin}${expParsed.pathname}`);
  } catch {
    // Preserve raw expectedAssetUrlPrefix if non-URL passed directly in tests.
  }
  const baseEntryPrefix = normalizedExpectedPrefix.endsWith('/assets/')
    ? normalizedExpectedPrefix.slice(0, -'assets/'.length)
    : null;

  const allSet = new Set<string>();
  const jsSet = new Set<string>();
  const cssSet = new Set<string>();
  const wrongPrefixSet = new Set<string>();
  const non200Set = new Set<string>();

  for (const res of validatedResponses) {
    if (!/^https?:\/\//i.test(res.url)) {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(res.url);
    } catch {
      continue;
    }
    const cleanUrl = normalizePercentEncodingCase(`${parsed.origin}${parsed.pathname}`);
    // Enforce strict single-origin offline runtime: any cross-origin HTTP(S) request is disallowed.
    if (expectedOrigin !== null && parsed.origin !== expectedOrigin) {
      wrongPrefixSet.add(cleanUrl);
      continue;
    }
    // Enforce strict subpath mount containment: any same-origin request escaping baseEntryPrefix is disallowed.
    if (baseEntryPrefix !== null && !cleanUrl.startsWith(baseEntryPrefix)) {
      wrongPrefixSet.add(cleanUrl);
      continue;
    }
    const isJsByExt = /\.(?:js|mjs)$/i.test(parsed.pathname);
    const isCssByExt = /\.css$/i.test(parsed.pathname);
    const isJsByMime = /(?:javascript|ecmascript)/i.test(res.mimeType);
    const isCssByMime = /\btext\/css\b/i.test(res.mimeType);
    const isJsOrCss = isJsByExt || isCssByExt || isJsByMime || isCssByMime;
    // For requests under the deployment base prefix (e.g. "/assets/v1/"), check for "assets/"
    // strictly on the relative path *after* the deployment mount point (case-insensitively) so
    // non-JS/CSS files like index.html or favicon.ico under an "/assets/..." subpath are not false-flagged.
    const relAfterBase =
      baseEntryPrefix !== null && cleanUrl.startsWith(baseEntryPrefix)
        ? cleanUrl.slice(baseEntryPrefix.length)
        : null;
    const mentionsAssets =
      relAfterBase !== null
        ? /^assets\//i.test(relAfterBase) || /\/assets\//i.test(relAfterBase)
        : /\/assets\//i.test(parsed.pathname);
    if (!isJsOrCss && !mentionsAssets) {
      continue;
    }
    if (!cleanUrl.startsWith(normalizedExpectedPrefix)) {
      wrongPrefixSet.add(cleanUrl);
      continue;
    }
    if (res.status !== 200) {
      non200Set.add(`${cleanUrl} (status=${res.status})`);
      continue;
    }
    allSet.add(cleanUrl);
    if (isJsByExt || isJsByMime) {
      jsSet.add(cleanUrl);
    } else if (isCssByExt || isCssByMime) {
      cssSet.add(cleanUrl);
    }
  }

  return {
    allAssetUrls: Array.from(allSet).sort(),
    jsChunkUrls: Array.from(jsSet).sort(),
    cssChunkUrls: Array.from(cssSet).sort(),
    wrongPrefixAssetUrls: Array.from(wrongPrefixSet).sort(),
    non200AssetUrls: Array.from(non200Set).sort(),
  };
}

export function computePlaythroughDigestPassed(input: {
  readonly errorCount: number;
  readonly desyncErrorCount: number;
  readonly outcome: string;
  readonly canvasNonBlank: boolean;
  readonly httpErrorCount: number;
  readonly loadingFailureCount: number;
  readonly expectedAssetPrefix: string | null;
  readonly wrongPrefixAssetCount: number;
  readonly non200AssetCount: number;
  readonly jsChunkCount: number;
  readonly cssChunkCount: number;
  readonly emittedChunkCount: number;
}): boolean {
  const rawInput: unknown = input;
  if (!isPlainObject(rawInput)) {
    throw new Error(
      `Invalid playthrough digest input "${formatUntrustedValue(rawInput)}" (expected plain object).`,
    );
  }
  const readFiniteCount = (key: string): number => {
    const val: unknown = safeReadProp(rawInput, key, `playthrough digest input.${key}`);
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
      throw new Error(
        `Invalid playthrough digest input.${key} "${formatUntrustedValue(val)}" (expected non-negative safe integer).`,
      );
    }
    return val;
  };
  const errorCount = readFiniteCount('errorCount');
  const desyncErrorCount = readFiniteCount('desyncErrorCount');
  const outcome: unknown = safeReadProp(rawInput, 'outcome', 'playthrough digest input.outcome');
  if (typeof outcome !== 'string') {
    throw new Error(
      `Invalid playthrough digest input.outcome "${formatUntrustedValue(outcome)}" (expected string).`,
    );
  }
  const canvasNonBlank: unknown = safeReadProp(
    rawInput,
    'canvasNonBlank',
    'playthrough digest input.canvasNonBlank',
  );
  if (typeof canvasNonBlank !== 'boolean') {
    throw new Error(
      `Invalid playthrough digest input.canvasNonBlank "${formatUntrustedValue(canvasNonBlank)}" (expected boolean).`,
    );
  }
  const httpErrorCount = readFiniteCount('httpErrorCount');
  const loadingFailureCount = readFiniteCount('loadingFailureCount');
  const expectedAssetPrefix: unknown = safeReadProp(
    rawInput,
    'expectedAssetPrefix',
    'playthrough digest input.expectedAssetPrefix',
  );
  if (expectedAssetPrefix !== null && typeof expectedAssetPrefix !== 'string') {
    throw new Error(
      `Invalid playthrough digest input.expectedAssetPrefix "${formatUntrustedValue(expectedAssetPrefix)}" (expected string or null).`,
    );
  }
  const wrongPrefixAssetCount = readFiniteCount('wrongPrefixAssetCount');
  const non200AssetCount = readFiniteCount('non200AssetCount');
  const jsChunkCount = readFiniteCount('jsChunkCount');
  const cssChunkCount = readFiniteCount('cssChunkCount');
  const emittedChunkCount = readFiniteCount('emittedChunkCount');

  const isTerminal = outcome === 'victory' || outcome === 'gameover';
  const assetChecksOk =
    expectedAssetPrefix === null ||
    (wrongPrefixAssetCount === 0 &&
      non200AssetCount === 0 &&
      jsChunkCount > 0 &&
      cssChunkCount > 0 &&
      emittedChunkCount > 0);
  return (
    errorCount === 0 &&
    desyncErrorCount === 0 &&
    isTerminal &&
    canvasNonBlank &&
    httpErrorCount === 0 &&
    loadingFailureCount === 0 &&
    assetChecksOk
  );
}

export function evaluatePlaythroughStageFailures(
  input: PlaythroughStageFailureInput,
): readonly string[] {
  const rawInput: unknown = input;
  if (!isPlainObject(rawInput)) {
    throw new Error(
      `Invalid playthrough stage failure input "${formatUntrustedValue(rawInput)}" (expected plain object).`,
    );
  }
  const stageLabel: unknown = safeReadProp(
    rawInput,
    'stageLabel',
    'playthrough stage failure input.stageLabel',
  );
  if (typeof stageLabel !== 'string') {
    throw new Error(
      `Invalid playthrough stage failure input.stageLabel "${formatUntrustedValue(stageLabel)}" (expected string).`,
    );
  }
  const expectedAssetPrefix: unknown = safeReadProp(
    rawInput,
    'expectedAssetPrefix',
    'playthrough stage failure input.expectedAssetPrefix',
  );
  if (expectedAssetPrefix !== null && typeof expectedAssetPrefix !== 'string') {
    throw new Error(
      `Invalid playthrough stage failure input.expectedAssetPrefix "${formatUntrustedValue(expectedAssetPrefix)}" (expected string or null).`,
    );
  }
  const canvasNonBlank: unknown = safeReadProp(
    rawInput,
    'canvasNonBlank',
    'playthrough stage failure input.canvasNonBlank',
  );
  if (typeof canvasNonBlank !== 'boolean') {
    throw new Error(
      `Invalid playthrough stage failure input.canvasNonBlank "${formatUntrustedValue(canvasNonBlank)}" (expected boolean).`,
    );
  }
  const readDenseStrings = (rawArr: unknown, label: string): readonly string[] => {
    const entries = safeReadDenseArray(rawArr, label);
    const out: string[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const item: unknown = entries[i];
      if (typeof item !== 'string') {
        throw new Error(`Invalid ${label}[${i}] "${formatUntrustedValue(item)}" (expected string).`);
      }
      out.push(item);
    }
    return out;
  };
  const wrongPrefixAssetUrls = readDenseStrings(
    safeReadProp(
      rawInput,
      'wrongPrefixAssetUrls',
      'playthrough stage failure input.wrongPrefixAssetUrls',
    ),
    'playthrough stage failure input.wrongPrefixAssetUrls',
  );
  const non200AssetUrls = readDenseStrings(
    safeReadProp(rawInput, 'non200AssetUrls', 'playthrough stage failure input.non200AssetUrls'),
    'playthrough stage failure input.non200AssetUrls',
  );
  const readFiniteField = (obj: Readonly<Record<string, unknown>>, key: string, label: string): number => {
    const val: unknown = safeReadProp(obj, key, label);
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val < 0) {
      throw new Error(
        `Invalid ${label} "${formatUntrustedValue(val)}" (expected non-negative safe integer).`,
      );
    }
    return val;
  };
  const jsChunkCount = readFiniteField(
    rawInput,
    'jsChunkCount',
    'playthrough stage failure input.jsChunkCount',
  );
  const cssChunkCount = readFiniteField(
    rawInput,
    'cssChunkCount',
    'playthrough stage failure input.cssChunkCount',
  );
  const rawDigest: unknown = safeReadProp(
    rawInput,
    'digest',
    'playthrough stage failure input.digest',
  );
  if (!isPlainObject(rawDigest)) {
    throw new Error(
      `Invalid playthrough stage failure input.digest "${formatUntrustedValue(rawDigest)}" (expected plain object).`,
    );
  }
  const rawHttpErrors = safeReadDenseArray(
    safeReadProp(rawDigest, 'httpErrors', 'playthrough stage failure input.digest.httpErrors'),
    'playthrough stage failure input.digest.httpErrors',
  );
  const httpErrors: Array<{ readonly status: number; readonly url: string }> = [];
  for (let i = 0; i < rawHttpErrors.length; i += 1) {
    const item: unknown = rawHttpErrors[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid playthrough stage failure input.digest.httpErrors[${i}] "${formatUntrustedValue(item)}" (expected plain object).`,
      );
    }
    const status = readFiniteField(
      item,
      'status',
      `playthrough stage failure input.digest.httpErrors[${i}].status`,
    );
    const url: unknown = safeReadProp(
      item,
      'url',
      `playthrough stage failure input.digest.httpErrors[${i}].url`,
    );
    if (typeof url !== 'string') {
      throw new Error(
        `Invalid playthrough stage failure input.digest.httpErrors[${i}].url "${formatUntrustedValue(url)}" (expected string).`,
      );
    }
    httpErrors.push({ status, url });
  }
  const rawLoadingFailures = safeReadDenseArray(
    safeReadProp(
      rawDigest,
      'loadingFailures',
      'playthrough stage failure input.digest.loadingFailures',
    ),
    'playthrough stage failure input.digest.loadingFailures',
  );
  const loadingFailures: Array<{ readonly url: string; readonly errorText: string }> = [];
  for (let i = 0; i < rawLoadingFailures.length; i += 1) {
    const item: unknown = rawLoadingFailures[i];
    if (!isPlainObject(item)) {
      throw new Error(
        `Invalid playthrough stage failure input.digest.loadingFailures[${i}] "${formatUntrustedValue(item)}" (expected plain object).`,
      );
    }
    const url: unknown = safeReadProp(
      item,
      'url',
      `playthrough stage failure input.digest.loadingFailures[${i}].url`,
    );
    const errorText: unknown = safeReadProp(
      item,
      'errorText',
      `playthrough stage failure input.digest.loadingFailures[${i}].errorText`,
    );
    if (typeof url !== 'string') {
      throw new Error(
        `Invalid playthrough stage failure input.digest.loadingFailures[${i}].url "${formatUntrustedValue(url)}" (expected string).`,
      );
    }
    if (typeof errorText !== 'string') {
      throw new Error(
        `Invalid playthrough stage failure input.digest.loadingFailures[${i}].errorText "${formatUntrustedValue(errorText)}" (expected string).`,
      );
    }
    loadingFailures.push({ url, errorText });
  }
  const emittedChunkCount = readFiniteField(
    rawDigest,
    'emittedChunkCount',
    'playthrough stage failure input.digest.emittedChunkCount',
  );
  const errorCount = readFiniteField(
    rawDigest,
    'errorCount',
    'playthrough stage failure input.digest.errorCount',
  );
  const desyncErrorCount = readFiniteField(
    rawDigest,
    'desyncErrorCount',
    'playthrough stage failure input.digest.desyncErrorCount',
  );
  const outcome: unknown = safeReadProp(
    rawDigest,
    'outcome',
    'playthrough stage failure input.digest.outcome',
  );
  if (typeof outcome !== 'string') {
    throw new Error(
      `Invalid playthrough stage failure input.digest.outcome "${formatUntrustedValue(outcome)}" (expected string).`,
    );
  }
  const passed: unknown = safeReadProp(
    rawDigest,
    'passed',
    'playthrough stage failure input.digest.passed',
  );
  if (typeof passed !== 'boolean') {
    throw new Error(
      `Invalid playthrough stage failure input.digest.passed "${formatUntrustedValue(passed)}" (expected boolean).`,
    );
  }

  const reasons: string[] = [];

  if (httpErrors.length > 0) {
    reasons.push(
      `${stageLabel} had ${httpErrors.length} HTTP >= 400 response(s): ${httpErrors.map((e) => `${e.status} ${e.url}`).join(', ')}`,
    );
  }
  if (loadingFailures.length > 0) {
    reasons.push(
      `${stageLabel} had ${loadingFailures.length} loading failure(s): ${loadingFailures.map((f) => `${f.url} (${f.errorText})`).join(', ')}`,
    );
  }
  if (expectedAssetPrefix !== null) {
    if (wrongPrefixAssetUrls.length > 0) {
      reasons.push(
        `${stageLabel} leaked asset request(s) outside "${expectedAssetPrefix}": ${wrongPrefixAssetUrls.join(', ')}`,
      );
    }
    if (non200AssetUrls.length > 0) {
      reasons.push(
        `${stageLabel} had non-200 asset response(s): ${non200AssetUrls.join(', ')}`,
      );
    }
    if (jsChunkCount <= 0 || cssChunkCount <= 0) {
      reasons.push(
        `${stageLabel} expected >=1 JS & >=1 CSS under "${expectedAssetPrefix}", got js=${jsChunkCount}, css=${cssChunkCount}.`,
      );
    }
    if (emittedChunkCount <= 0) {
      reasons.push(`${stageLabel} loaded 0 emitted chunks under "${expectedAssetPrefix}".`);
    }
  }
  if (!canvasNonBlank) {
    reasons.push(`${stageLabel} canvas appeared blank.`);
  }
  if (errorCount !== 0) {
    reasons.push(`${stageLabel} had ${errorCount} browser error(s).`);
  }
  if (desyncErrorCount !== 0) {
    reasons.push(`${stageLabel} had ${desyncErrorCount} DOM desync error(s).`);
  }
  if (outcome !== 'victory' && outcome !== 'gameover') {
    reasons.push(`${stageLabel} ended with non-terminal outcome "${outcome}".`);
  }
  if (reasons.length === 0 && !passed) {
    reasons.push(`${stageLabel} reported passed=false.`);
  }

  return reasons;
}

function createMemoryStorage(initialEntries: Readonly<Record<string, string | null>>): StorageLike {
  const map = new Map<string, string>();
  for (const [key, value] of Object.entries(initialEntries)) {
    if (value !== null) {
      map.set(key, value);
    }
  }
  return {
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

function chooseSafeExploreStep(
  initialShadow: ReturnType<typeof createShadowRun>,
): { readonly key: string; readonly nextShadow: ReturnType<typeof createShadowRun> } {
  const dirs: readonly ('right' | 'left' | 'down' | 'up')[] = ['right', 'left', 'down', 'up'];
  for (const dir of dirs) {
    const next = stepShadow(initialShadow, { type: 'move', dir });
    if (
      next.phase === 'explore' &&
      next.stats.stepsTaken > initialShadow.stats.stepsTaken &&
      next.pendingShrineOffer == null &&
      next.pendingBattleReward == null &&
      next.pendingSanctuaryId == null &&
      next.pendingVaultId == null &&
      next.pendingAltarId == null &&
      next.pendingEliteTrialId == null
    ) {
      return {
        key: DIR_TO_KEY[dir],
        nextShadow: next,
      };
    }
  }
  return {
    key: 'Space',
    nextShadow: stepShadow(initialShadow, { type: 'wait' }),
  };
}

function buildRunUrl(
  baseWithTrailingSlash: string,
  seed: number,
  floors: number,
  browserModes: BrowserRunModeFlags,
  extraParams?: string,
): string {
  const modeQuery = serializeBrowserRunModeQuery(browserModes);
  const queryParts = [`seed=${seed}`, `floors=${floors}`];
  if (modeQuery.length > 0) {
    queryParts.push(modeQuery);
  }
  if (extraParams !== undefined && extraParams.length > 0) {
    queryParts.push(extraParams);
  }
  return `${baseWithTrailingSlash}?${queryParts.join('&')}`;
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  stage: string,
): Promise<T> {
  if (signal === undefined) {
    return promise;
  }
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(new Error(`Preview smoke aborted by signal during ${stage}.`));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      void promise.catch(() => {});
      reject(new Error(`Preview smoke aborted by signal during ${stage}.`));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function waitForAppReadyAbortable(
  page: CdpPage,
  signal: AbortSignal | undefined,
  timeoutMs: number = 15_000,
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (signal?.aborted) {
      throw new Error('Preview smoke aborted by signal while waiting for app ready.');
    }
    try {
      const dom = await readDomSnapshot(page);
      if (dom.ready) {
        return;
      }
    } catch {
      if (signal?.aborted) {
        throw new Error('Preview smoke aborted by signal while waiting for app ready.');
      }
    }
    await sleep(60);
  }
  // Delegate final check/error formatting consistently on non-abort timeout.
  await waitForAppReady(page, 1);
}

async function runRootSmokePage(options: {
  readonly browser: CdpBrowserClient;
  readonly baseUrl: string;
  readonly seed: number;
  readonly floors: number;
  readonly signal?: AbortSignal;
}): Promise<RootSmokeCheckReport> {
  if (options.signal?.aborted) {
    throw new Error('Preview smoke aborted by signal before root smoke page.');
  }
  const page = await options.browser.createIsolatedPage({ width: 1280, height: 720 });
  const failureReasons: string[] = [];
  let netTracker: NetworkTrackerHandle | null = null;

  try {
    netTracker = await attachNetworkTracker(page);
    await installPassiveProbe(page);
    await page.setReducedMotionMedia(false);

    // Note: ExploreScene disables persistRun on isolated `?seed=` boots unless `&resume=1` is supplied.
    // On a fresh isolated BrowserContext (empty localStorage), `&resume=1` starts a fresh run with the
    // exact requested seed/floors while keeping `persistRun=true` so `pagehide` flushes `nightcodex.run.v1`.
    const bootUrl = buildRunUrl(
      `${options.baseUrl}/`,
      options.seed,
      options.floors,
      DEFAULT_BROWSER_RUN_MODE_FLAGS,
      'resume=1',
    );
    await page.navigate(bootUrl);
    await waitForAppReadyAbortable(page, options.signal);
    await markGameplayReadyAndAnchor(page);
    await sleep(60);

    const bootNetSnap = netTracker.getSnapshot();
    const bootAssetAudit = extractAssetChunkUrls(bootNetSnap.responses, `${options.baseUrl}/assets/`);

    if (bootNetSnap.httpErrors.length > 0) {
      failureReasons.push(
        `Root preview smoke had ${bootNetSnap.httpErrors.length} HTTP >= 400 response(s): ${bootNetSnap.httpErrors.map((e) => `${e.status} ${e.url}`).join(', ')}`,
      );
    }
    if (bootNetSnap.loadingFailures.length > 0) {
      failureReasons.push(
        `Root preview smoke had ${bootNetSnap.loadingFailures.length} Network.loadingFailed event(s): ${bootNetSnap.loadingFailures.map((f) => `${f.url} (${f.errorText})`).join(', ')}`,
      );
    }
    if (bootAssetAudit.wrongPrefixAssetUrls.length > 0) {
      failureReasons.push(
        `Root preview smoke leaked asset request(s) outside "${options.baseUrl}/assets/": ${bootAssetAudit.wrongPrefixAssetUrls.join(', ')}`,
      );
    }
    if (bootAssetAudit.non200AssetUrls.length > 0) {
      failureReasons.push(
        `Root preview smoke had non-200 asset response(s): ${bootAssetAudit.non200AssetUrls.join(', ')}`,
      );
    }
    if (bootAssetAudit.jsChunkUrls.length === 0) {
      failureReasons.push('Root preview smoke loaded 0 JS chunks under ./assets/.');
    }
    if (bootAssetAudit.cssChunkUrls.length === 0) {
      failureReasons.push('Root preview smoke loaded 0 CSS stylesheets under ./assets/.');
    }

    const canvasInfo = await page.evaluate<{
      readonly found: boolean;
      readonly width: number;
      readonly height: number;
    }>(`(() => {
      const c = document.querySelector('.nc-stage-canvas-host canvas');
      if (!(c instanceof HTMLCanvasElement)) {
        return { found: false, width: 0, height: 0 };
      }
      return { found: true, width: c.width, height: c.height };
    })()`);
    const canvasNonBlank = await verifyCanvasNonBlank(page);
    if (!canvasInfo.found || canvasInfo.width !== 1280 || canvasInfo.height !== 720) {
      failureReasons.push(
        `Root preview smoke expected 1280x720 canvas inside .nc-stage-canvas-host, got found=${String(canvasInfo.found)} ${canvasInfo.width}x${canvasInfo.height}.`,
      );
    }
    if (!canvasNonBlank) {
      failureReasons.push('Root preview smoke main canvas appears blank on boot.');
    }

    const initialTelemetry = await collectProbeTelemetry(page);
    if (initialTelemetry.errors.length > 0) {
      failureReasons.push(
        `Root preview smoke recorded ${initialTelemetry.errors.length} boot console/runtime/probe error(s).`,
      );
    }

    // Responsive resize verification across 1024x640, 1440x900, 1280x720
    const resizeChecks: ResizeCheckpointReport[] = [];
    for (const bp of RESPONSIVE_BREAKPOINTS) {
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: bp.width,
        height: bp.height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await page.evaluate<void>(
        `new Promise((resolve) => {
          window.dispatchEvent(new Event('resize'));
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        })`,
        true,
      );
      await sleep(50);
      await page.waitAnimationFrame();

      const rect = await page.evaluate<{
        readonly found: boolean;
        readonly width: number;
        readonly height: number;
        readonly left: number;
        readonly top: number;
        readonly right: number;
        readonly bottom: number;
      }>(`(() => {
        const c = document.querySelector('.nc-stage-canvas-host canvas');
        if (!(c instanceof HTMLCanvasElement)) {
          return { found: false, width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 };
        }
        const r = c.getBoundingClientRect();
        return {
          found: true,
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
          left: Math.round(r.left * 100) / 100,
          top: Math.round(r.top * 100) / 100,
          right: Math.round(r.right * 100) / 100,
          bottom: Math.round(r.bottom * 100) / 100,
        };
      })()`);

      const bpCanvasNonBlank = await verifyCanvasNonBlank(page);
      const bpDom = await readDomSnapshot(page);
      const bpTelemetry = await collectProbeTelemetry(page);
      const canvasVisible = rect.found && rect.width > 0 && rect.height > 0;
      const fitsViewport =
        canvasVisible &&
        rect.left >= -2 &&
        rect.top >= -2 &&
        rect.right <= bp.width + 2 &&
        rect.bottom <= bp.height + 2;
      const aspectRatio = rect.height > 0 ? rect.width / rect.height : 0;
      const aspectRatioOk = canvasVisible && Math.abs(aspectRatio - 16 / 9) < 0.08;
      const passed =
        canvasVisible &&
        fitsViewport &&
        aspectRatioOk &&
        bpCanvasNonBlank &&
        bpDom.ready &&
        bpTelemetry.errors.length === 0;

      resizeChecks.push({
        viewportWidth: bp.width,
        viewportHeight: bp.height,
        canvasVisible,
        canvasRectWidth: rect.width,
        canvasRectHeight: rect.height,
        fitsViewport,
        aspectRatioOk,
        canvasNonBlank: bpCanvasNonBlank,
        ready: bpDom.ready,
        errorCount: bpTelemetry.errors.length,
        passed,
      });

      if (!passed) {
        failureReasons.push(
          `Responsive resize ${bp.width}x${bp.height} failed (visible=${String(canvasVisible)}, rect=${rect.width}x${rect.height}, fits=${String(fitsViewport)}, ratioOk=${String(aspectRatioOk)}, nonBlank=${String(bpCanvasNonBlank)}, ready=${String(bpDom.ready)}, errors=${bpTelemetry.errors.length}).`,
        );
      }
    }

    // 1 key press + pagehide -> verify localStorage['nightcodex.run.v1'] parses via loadRunSave
    const initialShadow = createShadowRun(options.seed, options.floors, {
      browserModes: resolveBrowserRunModeFlags(bootUrl),
    });
    const chosenStep = chooseSafeExploreStep(initialShadow);
    await page.pressKey(chosenStep.key);
    await page.waitAnimationFrame();

    const syncAfterMove = await waitForDomSync(page, chosenStep.nextShadow, {
      checkCoords: true,
      context: 'prod-root-smoke/post-move',
    });
    if (syncAfterMove.errors.length > 0) {
      failureReasons.push(
        `Root preview smoke post-move DOM sync failed: ${syncAfterMove.errors.join('; ')}`,
      );
    }

    await page.evaluate<void>("window.dispatchEvent(new Event('pagehide'))");
    await page.waitAnimationFrame();

    const rawRunSave = await page.evaluate<string | null>(
      `window.localStorage.getItem(${JSON.stringify(RUN_STORAGE_KEY)})`,
    );
    const expectedStateHash = hashShadow(chosenStep.nextShadow);
    const expectedStepsTaken = chosenStep.nextShadow.stats.stepsTaken;
    const loadedSave = loadRunSave(createMemoryStorage({ [RUN_STORAGE_KEY]: rawRunSave }));

    let pagehideSave: PageHideSaveCheckReport;
    if (loadedSave.status === 'ok') {
      const hashMatched = loadedSave.data.stateHash === expectedStateHash;
      const stepsMatched = loadedSave.data.state.stats.stepsTaken === expectedStepsTaken;
      const passed = rawRunSave !== null && hashMatched && stepsMatched;
      pagehideSave = {
        passed,
        actionKey: chosenStep.key,
        rawPresent: rawRunSave !== null,
        status: loadedSave.status,
        stateHash: loadedSave.data.stateHash,
        expectedStateHash,
        hashMatched,
        stepsTaken: loadedSave.data.state.stats.stepsTaken,
        expectedStepsTaken,
        ...(!hashMatched
          ? { reason: `stateHash mismatch (${loadedSave.data.stateHash} !== ${expectedStateHash})` }
          : !stepsMatched
            ? {
                reason: `stepsTaken mismatch (${loadedSave.data.state.stats.stepsTaken} !== ${expectedStepsTaken})`,
              }
            : {}),
      };
      if (!passed) {
        failureReasons.push(
          `pagehide localStorage[${RUN_STORAGE_KEY}] verification failed: ${pagehideSave.reason ?? 'unknown'}.`,
        );
      }
    } else {
      const reason =
        loadedSave.status === 'corrupted'
          ? loadedSave.reason
          : loadedSave.status === 'empty'
            ? (loadedSave.reason ?? 'empty')
            : `version_mismatch(${String(loadedSave.foundVersion)})`;
      pagehideSave = {
        passed: false,
        actionKey: chosenStep.key,
        rawPresent: rawRunSave !== null,
        status: loadedSave.status,
        stateHash: null,
        expectedStateHash,
        hashMatched: false,
        stepsTaken: null,
        expectedStepsTaken,
        reason,
      };
      failureReasons.push(
        `pagehide localStorage[${RUN_STORAGE_KEY}] loadRunSave failed: status=${loadedSave.status} (${reason}).`,
      );
    }

    const preUnloadTelemetry = await collectProbeTelemetry(page);
    const cdpErrorsBeforeUnload = page.getCdpErrors().length;

    // Re-snapshot network tracker right before stopping so post-boot resize/move/pagehide errors are never lost.
    const finalNetSnap = netTracker.getSnapshot();
    const finalAssetAudit = extractAssetChunkUrls(
      finalNetSnap.responses,
      `${options.baseUrl}/assets/`,
    );
    await netTracker.stop();
    netTracker = null;

    if (finalNetSnap.httpErrors.length > bootNetSnap.httpErrors.length) {
      const postBootHttp = finalNetSnap.httpErrors.slice(bootNetSnap.httpErrors.length);
      failureReasons.push(
        `Root preview smoke had ${postBootHttp.length} post-boot HTTP >= 400 response(s): ${postBootHttp.map((e) => `${e.status} ${e.url}`).join(', ')}`,
      );
    }
    if (finalNetSnap.loadingFailures.length > bootNetSnap.loadingFailures.length) {
      const postBootFails = finalNetSnap.loadingFailures.slice(bootNetSnap.loadingFailures.length);
      failureReasons.push(
        `Root preview smoke had ${postBootFails.length} post-boot Network.loadingFailed event(s): ${postBootFails.map((f) => `${f.url} (${f.errorText})`).join(', ')}`,
      );
    }
    const bootWrongSet = new Set(bootAssetAudit.wrongPrefixAssetUrls);
    const postBootWrong = finalAssetAudit.wrongPrefixAssetUrls.filter((u) => !bootWrongSet.has(u));
    if (postBootWrong.length > 0) {
      failureReasons.push(
        `Root preview smoke leaked post-boot asset request(s) outside "${options.baseUrl}/assets/": ${postBootWrong.join(', ')}`,
      );
    }
    const bootNon200Set = new Set(bootAssetAudit.non200AssetUrls);
    const postBootNon200 = finalAssetAudit.non200AssetUrls.filter((u) => !bootNon200Set.has(u));
    if (postBootNon200.length > 0) {
      failureReasons.push(
        `Root preview smoke had post-boot non-200 asset response(s): ${postBootNon200.join(', ')}`,
      );
    }

    // Navigate to about:blank and assert 0 unload/teardown errors
    await page.navigate('about:blank');
    await sleep(50);

    const postUnloadCdpErrors = page.getCdpErrors().slice(cdpErrorsBeforeUnload);
    if (postUnloadCdpErrors.length > 0) {
      failureReasons.push(
        `Navigation to about:blank produced ${postUnloadCdpErrors.length} unload error(s): ${postUnloadCdpErrors.map((e) => e.message).join('; ')}`,
      );
    }

    const allErrors: readonly BrowserErrorEvent[] = [
      ...preUnloadTelemetry.errors,
      ...postUnloadCdpErrors,
    ];
    if (preUnloadTelemetry.errors.length > 0 && initialTelemetry.errors.length === 0) {
      failureReasons.push(
        `Root preview smoke recorded ${preUnloadTelemetry.errors.length} runtime/console/probe error(s) before unload.`,
      );
    }

    return {
      ok: failureReasons.length === 0,
      url: bootUrl,
      canvasWidth: canvasInfo.width,
      canvasHeight: canvasInfo.height,
      canvasNonBlank,
      emittedChunkUrls: finalAssetAudit.allAssetUrls,
      emittedChunkCount: finalAssetAudit.allAssetUrls.length,
      jsChunkCount: finalAssetAudit.jsChunkUrls.length,
      cssChunkCount: finalAssetAudit.cssChunkUrls.length,
      httpErrors: finalNetSnap.httpErrors,
      loadingFailures: finalNetSnap.loadingFailures,
      resizeChecks,
      pagehideSave,
      unloadErrorCount: postUnloadCdpErrors.length,
      errors: allErrors,
      failureReasons,
    };
  } finally {
    if (netTracker !== null) {
      await netTracker.stop();
    }
    await page.close().catch(() => {});
  }
}

async function runPlaythroughOnOrigin(options: {
  readonly browser: CdpBrowserClient;
  readonly baseWithTrailingSlash: string;
  readonly expectedAssetPrefix: string | null;
  readonly seed: number;
  readonly floors: number;
  readonly runLabel: string;
  readonly screenshotsDir: string | null;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly digest: PreviewPlaythroughDigest;
  readonly summary: PlaythroughSummary;
  readonly canvasNonBlank: boolean;
  readonly wrongPrefixAssetUrls: readonly string[];
  readonly non200AssetUrls: readonly string[];
  readonly jsChunkCount: number;
  readonly cssChunkCount: number;
}> {
  if (options.signal?.aborted) {
    throw new Error(`Preview smoke aborted by signal before ${options.runLabel}.`);
  }
  const page = await options.browser.createIsolatedPage({ width: 1280, height: 720 });
  let netTracker: NetworkTrackerHandle | null = null;

  try {
    // Always attach network tracker (including Step 3 vite dev & screenshot pass) so HTTP 4xx/5xx
    // and Network.loadingFailed events are never silently ignored.
    netTracker = await attachNetworkTracker(page);
    await installPassiveProbe(page);
    await page.setReducedMotionMedia(false);

    const url = buildRunUrl(
      options.baseWithTrailingSlash,
      options.seed,
      options.floors,
      DEFAULT_BROWSER_RUN_MODE_FLAGS,
    );
    await page.navigate(url);
    await waitForAppReadyAbortable(page, options.signal);
    const motionVerification = await configureMotionPreset(page, 'normal');
    await sleep(60);

    const canvasNonBlank = await verifyCanvasNonBlank(page);
    const anchored = await markGameplayReadyAndAnchor(page);
    if (!anchored) {
      throw new Error(`markGameplayReadyAndAnchor timed out for ${options.runLabel}.`);
    }

    const initialShadow = createShadowRun(options.seed, options.floors, {
      browserModes: resolveBrowserRunModeFlags(url),
    });

    const summary = await playRunOnPage({
      page,
      initialShadow,
      seed: options.seed,
      floors: options.floors,
      preset: 'normal',
      runLabel: options.runLabel,
      motionVerification,
      stopAfterFloor: null,
      targetFloor: null,
      maxSteps: PLAYTHROUGH_MAX_STEPS,
      screenshotsDir: options.screenshotsDir,
    });

    let emittedChunkUrls: readonly string[] = [];
    let httpErrors: readonly NetworkHttpError[] = [];
    let loadingFailures: readonly NetworkLoadingFailure[] = [];
    let wrongPrefixAssetUrls: readonly string[] = [];
    let non200AssetUrls: readonly string[] = [];
    let jsChunkCount = 0;
    let cssChunkCount = 0;

    if (netTracker !== null) {
      // Snapshot after full gameplay so any lazy/dynamic chunk or runtime asset failure is also caught.
      const netSnap = netTracker.getSnapshot();
      httpErrors = netSnap.httpErrors;
      loadingFailures = netSnap.loadingFailures;
      if (options.expectedAssetPrefix !== null) {
        const assetAudit = extractAssetChunkUrls(netSnap.responses, options.expectedAssetPrefix);
        emittedChunkUrls = assetAudit.allAssetUrls;
        wrongPrefixAssetUrls = assetAudit.wrongPrefixAssetUrls;
        non200AssetUrls = assetAudit.non200AssetUrls;
        jsChunkCount = assetAudit.jsChunkUrls.length;
        cssChunkCount = assetAudit.cssChunkUrls.length;
      }
      await netTracker.stop();
      netTracker = null;
    }

    const perfBudgetNotes: readonly string[] =
      options.screenshotsDir === null
        ? [
            ...validateRunPerfBudget(summary, summary.reloadSegments, {
              requireCanonical60Hz: true,
            }),
            ...validateBattleEntries([summary], 'normal', { requireCanonical60Hz: true }),
          ]
        : [];

    const passed = computePlaythroughDigestPassed({
      errorCount: summary.errors.length,
      desyncErrorCount: summary.desyncErrors.length,
      outcome: summary.outcome,
      canvasNonBlank,
      httpErrorCount: httpErrors.length,
      loadingFailureCount: loadingFailures.length,
      expectedAssetPrefix: options.expectedAssetPrefix,
      wrongPrefixAssetCount: wrongPrefixAssetUrls.length,
      non200AssetCount: non200AssetUrls.length,
      jsChunkCount,
      cssChunkCount,
      emittedChunkCount: emittedChunkUrls.length,
    });

    const digest: PreviewPlaythroughDigest = {
      runLabel: summary.runLabel,
      url,
      seed: summary.seed,
      floors: summary.floors,
      outcome: summary.outcome,
      finalPhase: summary.finalPhase,
      finalStateHash: summary.finalStateHash,
      browserDomDigest: summary.browserDomDigest,
      floorReached: summary.floorReached,
      finalFloor: summary.finalFloor,
      stepsTaken: summary.stepsTaken,
      battlesWon: summary.battlesWon,
      pactsSucceeded: summary.pactsSucceeded,
      relicsCollected: summary.relicsCollected,
      emittedChunkUrls,
      emittedChunkCount: emittedChunkUrls.length,
      httpErrors,
      loadingFailures,
      framePacing: summary.framePacing,
      longTasks: summary.longTasks,
      perfBudgetNotes,
      errorCount: summary.errors.length,
      desyncErrorCount: summary.desyncErrors.length,
      errors: summary.errors,
      desyncErrors: summary.desyncErrors,
      passed,
    };

    return {
      digest,
      summary,
      canvasNonBlank,
      wrongPrefixAssetUrls,
      non200AssetUrls,
      jsChunkCount,
      cssChunkCount,
    };
  } finally {
    if (netTracker !== null) {
      await netTracker.stop();
    }
    await page.close().catch(() => {});
  }
}

function formatUtcTimestamp(date: Date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function pickFirstDistinctScreenshot(
  tmpShotDir: string,
  safeLabel: string,
  candidateTags: readonly string[],
  usedSourcePaths: ReadonlySet<string>,
  usedTags: ReadonlySet<string>,
): { readonly tag: string; readonly sourcePath: string } | null {
  for (const tag of candidateTags) {
    if (usedTags.has(tag)) {
      continue;
    }
    const candidatePath = path.join(tmpShotDir, `${safeLabel}-${tag}.png`);
    const normalizedPath = normalizePathForCompare(candidatePath);
    if (usedSourcePaths.has(normalizedPath)) {
      continue;
    }
    try {
      const st = fs.lstatSync(candidatePath);
      if (!st.isSymbolicLink() && st.isFile() && st.size > 0) {
        return { tag, sourcePath: candidatePath };
      }
    } catch {
      // Candidate missing or unreadable; try next fallback tag.
    }
  }
  return null;
}

export function selectCanonicalScreenshots(
  tmpShotDir: string,
  safeLabel: string,
  timestamp: string,
): {
  readonly selections: readonly CanonicalScreenshotSelection[];
  readonly missingReasons: readonly string[];
} {
  const resolvedTmpShotDir = assertSafePreviewPath(tmpShotDir, 'tmpShotDir', 'directory path');
  const tmpAncestorCheck = findForbiddenSymlinkAncestor(resolvedTmpShotDir);
  if (tmpAncestorCheck.kind === 'symlink') {
    throw new Error(
      `Invalid tmpShotDir "${resolvedTmpShotDir}": traverses forbidden symlink ancestor "${tmpAncestorCheck.ancestor}".`,
    );
  }
  if (tmpAncestorCheck.kind === 'error') {
    throw new Error(
      `Invalid tmpShotDir "${resolvedTmpShotDir}": failed to inspect ancestor "${tmpAncestorCheck.ancestor}": ${tmpAncestorCheck.message}`,
    );
  }
  try {
    const dirStat = fs.lstatSync(resolvedTmpShotDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error(
        `Invalid tmpShotDir "${resolvedTmpShotDir}": must be a regular directory (symlinks are forbidden).`,
      );
    }
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      if (err instanceof Error && err.message.startsWith('Invalid tmpShotDir')) {
        throw err;
      }
      const msg = formatSafeUnknownError(err);
      throw new Error(`Invalid tmpShotDir "${resolvedTmpShotDir}": cannot inspect directory (${msg}).`);
    }
  }
  const rawSafeLabel: unknown = safeLabel;
  if (
    typeof rawSafeLabel !== 'string' ||
    rawSafeLabel.trim().length === 0 ||
    rawSafeLabel !== rawSafeLabel.trim() ||
    rawSafeLabel === '.' ||
    rawSafeLabel === '..' ||
    rawSafeLabel.endsWith('.') ||
    CONTROL_CHARS_RE.test(rawSafeLabel) ||
    /[<>:"/\\|?*]/.test(rawSafeLabel)
  ) {
    throw new Error(
      `Invalid safeLabel "${formatUntrustedValue(rawSafeLabel)}" (expected clean filename-safe label).`,
    );
  }
  const rawTimestamp: unknown = timestamp;
  if (
    typeof rawTimestamp !== 'string' ||
    rawTimestamp.trim().length === 0 ||
    rawTimestamp !== rawTimestamp.trim() ||
    rawTimestamp === '.' ||
    rawTimestamp === '..' ||
    rawTimestamp.endsWith('.') ||
    CONTROL_CHARS_RE.test(rawTimestamp) ||
    /[<>:"/\\|?*]/.test(rawTimestamp)
  ) {
    throw new Error(
      `Invalid timestamp "${formatUntrustedValue(rawTimestamp)}" (expected clean filename-safe timestamp string).`,
    );
  }
  const targets: ReadonlyArray<{
    readonly kind: 'explore' | 'battle' | 'final';
    readonly filename: string;
    readonly candidateTags: readonly string[];
  }> = [
    {
      kind: 'explore',
      filename: `prod-explore-${rawTimestamp}.png`,
      candidateTags: ['explore-start'],
    },
    {
      kind: 'battle',
      filename: `prod-battle-${rawTimestamp}.png`,
      candidateTags: ['battle-ready', 'boss-battle', 'boss-battle-f5'],
    },
    {
      kind: 'final',
      filename: `prod-final-${rawTimestamp}.png`,
      candidateTags: ['final', 'boss-battle-f5', 'boss-battle'],
    },
  ];

  const usedSourcePaths = new Set<string>();
  const usedTags = new Set<string>();
  const selections: CanonicalScreenshotSelection[] = [];
  const missingReasons: string[] = [];

  for (const target of targets) {
    const picked = pickFirstDistinctScreenshot(
      resolvedTmpShotDir,
      rawSafeLabel,
      target.candidateTags,
      usedSourcePaths,
      usedTags,
    );
    if (picked === null) {
      missingReasons.push(
        `Screenshot pass missing distinct candidate PNG for ${target.filename} (tried unused tags: ${target.candidateTags.join(', ')}).`,
      );
      continue;
    }
    usedTags.add(picked.tag);
    usedSourcePaths.add(normalizePathForCompare(picked.sourcePath));
    selections.push({
      kind: target.kind,
      filename: target.filename,
      tag: picked.tag,
      sourcePath: picked.sourcePath,
    });
  }

  return { selections, missingReasons };
}

export function commitCanonicalScreenshots(options: {
  readonly outputDir: string;
  readonly selections: readonly CanonicalScreenshotSelection[];
  readonly priorFailureCount: number;
  readonly signal?: AbortSignal;
}): {
  readonly files: readonly ScreenshotArtifactEntry[];
  readonly failureReasons: readonly string[];
} {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid screenshot commit options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const resolvedOutputDir = assertSafePreviewPath(
    safeReadProp(rawOptions, 'outputDir', 'screenshot commit options.outputDir'),
    'outputDir',
    'directory path',
  );
  const rawSelectionsEntries = safeReadDenseArray(
    safeReadProp(rawOptions, 'selections', 'screenshot commit options.selections'),
    'screenshot selections',
  );
  const rawPriorFailureCount: unknown = safeReadProp(
    rawOptions,
    'priorFailureCount',
    'screenshot commit options.priorFailureCount',
  );
  if (
    typeof rawPriorFailureCount !== 'number' ||
    !Number.isSafeInteger(rawPriorFailureCount) ||
    rawPriorFailureCount < 0
  ) {
    throw new Error(
      `Invalid priorFailureCount "${formatUntrustedValue(rawPriorFailureCount)}" (expected non-negative safe integer).`,
    );
  }
  const validatedSignal = assertOptionalAbortSignal(
    safeReadProp(rawOptions, 'signal', 'screenshot commit options.signal'),
  );
  if (validatedSignal?.aborted) {
    throw new Error('Preview smoke aborted by signal before writing screenshots.');
  }
  const failureReasons: string[] = [];

  if (rawPriorFailureCount > 0) {
    return { files: [], failureReasons };
  }
  if (rawSelectionsEntries.length !== 3) {
    failureReasons.push(
      `Expected 3 distinct canonical screenshot PNGs before writing, found ${rawSelectionsEntries.length}.`,
    );
    return { files: [], failureReasons };
  }

  // Validate selection kind/tag/filename/sourcePath upfront ONCE BEFORE any filesystem I/O.
  const normalizedSelections: {
    readonly picked: CanonicalScreenshotSelection;
    readonly resolvedSourcePath: string;
    readonly destPath: string;
  }[] = [];
  const seenLowerFilenames = new Set<string>();
  const seenKinds = new Set<'explore' | 'battle' | 'final'>();
  for (let i = 0; i < rawSelectionsEntries.length; i += 1) {
    const rawPicked: unknown = rawSelectionsEntries[i];
    if (!isPlainObject(rawPicked)) {
      throw new Error(
        `Invalid screenshot selection "${formatUntrustedValue(rawPicked)}" (expected plain object).`,
      );
    }
    const rawKind: unknown = safeReadProp(rawPicked, 'kind', `screenshot selection[${i}].kind`);
    if (rawKind !== 'explore' && rawKind !== 'battle' && rawKind !== 'final') {
      throw new Error(
        `Invalid screenshot kind "${formatUntrustedValue(rawKind)}" (expected "explore", "battle", or "final").`,
      );
    }
    if (seenKinds.has(rawKind)) {
      throw new Error(
        `Duplicate screenshot kind "${rawKind}" in commitCanonicalScreenshots (expected distinct explore, battle, final).`,
      );
    }
    seenKinds.add(rawKind);
    const rawTag: unknown = safeReadProp(rawPicked, 'tag', `screenshot selection[${i}].tag`);
    if (
      typeof rawTag !== 'string' ||
      rawTag.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawTag)
    ) {
      throw new Error(
        `Invalid screenshot tag "${formatUntrustedValue(rawTag)}" (expected non-empty control-char-free string).`,
      );
    }
    const fname: unknown = safeReadProp(rawPicked, 'filename', `screenshot selection[${i}].filename`);
    if (
      typeof fname !== 'string' ||
      fname.trim().length === 0 ||
      fname !== fname.trim() ||
      fname === '.' ||
      fname === '..' ||
      fname.startsWith('.') ||
      fname.length <= '.png'.length ||
      fname.includes('/') ||
      fname.includes('\\') ||
      fname.includes(':') ||
      fname.endsWith('.') ||
      fname.endsWith(' ') ||
      CONTROL_CHARS_RE.test(fname) ||
      /[<>:"/\\|?*]/.test(fname) ||
      WINDOWS_RESERVED_EXTRACT_SEGMENT_RE.test(fname) ||
      !fname.toLowerCase().endsWith('.png')
    ) {
      throw new Error(
        `Invalid screenshot filename "${formatUntrustedValue(fname)}" (expected clean ".png" basename).`,
      );
    }
    const lowerFname = fname.toLowerCase();
    if (seenLowerFilenames.has(lowerFname)) {
      throw new Error(
        `Duplicate or case-colliding screenshot filename "${fname}" in commitCanonicalScreenshots.`,
      );
    }
    seenLowerFilenames.add(lowerFname);
    const resolvedSourcePath = assertSafePreviewPath(
      safeReadProp(rawPicked, 'sourcePath', `screenshot selection[${i}].sourcePath`),
      'sourcePath',
      'file path',
    );
    const destPath = path.join(resolvedOutputDir, fname);
    if (!isStrictSubpath(resolvedOutputDir, destPath) || !pathsEqual(path.dirname(destPath), resolvedOutputDir)) {
      throw new Error(
        `Invalid screenshot filename "${fname}": destination escapes output directory "${resolvedOutputDir}".`,
      );
    }
    normalizedSelections.push({
      picked: {
        kind: rawKind,
        filename: fname,
        tag: rawTag,
        sourcePath: resolvedSourcePath,
      },
      resolvedSourcePath,
      destPath,
    });
  }

  // Validate all 3 source PNGs in memory before creating or mutating outputDir.
  const validatedPayloads: {
    readonly picked: CanonicalScreenshotSelection;
    readonly buf: Buffer;
    readonly destPath: string;
  }[] = [];

  for (const { picked, resolvedSourcePath, destPath } of normalizedSelections) {
    if (validatedSignal?.aborted) {
      throw new Error('Preview smoke aborted by signal while validating screenshots.');
    }
    const srcAncestorCheck = findForbiddenSymlinkAncestor(resolvedSourcePath);
    if (srcAncestorCheck.kind === 'symlink') {
      failureReasons.push(
        `Screenshot source "${resolvedSourcePath}" traverses forbidden symlink ancestor "${srcAncestorCheck.ancestor}".`,
      );
      continue;
    }
    if (srcAncestorCheck.kind === 'error') {
      failureReasons.push(
        `Cannot inspect screenshot source ancestor "${srcAncestorCheck.ancestor}": ${srcAncestorCheck.message}`,
      );
      continue;
    }
    let srcStat: fs.BigIntStats;
    try {
      srcStat = fs.lstatSync(resolvedSourcePath, { bigint: true });
    } catch {
      failureReasons.push(`Screenshot source file missing: "${resolvedSourcePath}".`);
      continue;
    }
    if (srcStat.isSymbolicLink() || !srcStat.isFile()) {
      failureReasons.push(`Screenshot source "${resolvedSourcePath}" is not a regular file.`);
      continue;
    }
    const readRes = readRegularFileSafeBounded({
      filePath: resolvedSourcePath,
      maxBytes: DEFAULT_MAX_ARTIFACT_READ_BYTES,
      minBytes: 0,
      label: `Screenshot source "${resolvedSourcePath}"`,
      expectedStat: srcStat,
    });
    if (!readRes.ok) {
      failureReasons.push(readRes.error);
      continue;
    }
    const buf = readRes.buffer;
    const hasPngHeader = buf.byteLength >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE);
    if (!hasPngHeader) {
      failureReasons.push(`Screenshot output "${picked.filename}" does not have a valid PNG signature.`);
      continue;
    }
    if (buf.byteLength <= MIN_SCREENSHOT_BYTES) {
      failureReasons.push(
        `Screenshot output "${picked.filename}" is ${buf.byteLength} bytes (must be > ${MIN_SCREENSHOT_BYTES} bytes).`,
      );
      continue;
    }
    validatedPayloads.push({
      picked,
      buf,
      destPath,
    });
  }

  if (failureReasons.length > 0 || validatedPayloads.length !== 3) {
    return { files: [], failureReasons };
  }

  // Verify outputDir ancestors, outputDir itself, and existing destination targets are non-symlink before writing anything.
  const outAncestorCheck = findForbiddenSymlinkAncestor(resolvedOutputDir);
  if (outAncestorCheck.kind === 'symlink') {
    failureReasons.push(
      `Refusing to write screenshots: outputDir "${resolvedOutputDir}" traverses forbidden symlink ancestor "${outAncestorCheck.ancestor}".`,
    );
    return { files: [], failureReasons };
  }
  if (outAncestorCheck.kind === 'error') {
    failureReasons.push(
      `Cannot inspect screenshotsDir ancestor "${outAncestorCheck.ancestor}": ${outAncestorCheck.message}`,
    );
    return { files: [], failureReasons };
  }
  let outDirStat: fs.Stats | null = null;
  try {
    outDirStat = fs.lstatSync(resolvedOutputDir);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      const msg = formatUnknownError(err);
      failureReasons.push(`Cannot inspect screenshotsDir "${resolvedOutputDir}": ${msg}`);
      return { files: [], failureReasons };
    }
  }
  if (outDirStat !== null && (outDirStat.isSymbolicLink() || !outDirStat.isDirectory())) {
    failureReasons.push(
      `Refusing to write screenshots to non-regular directory "${resolvedOutputDir}".`,
    );
    return { files: [], failureReasons };
  }

  const existingDestFlags: boolean[] = [];
  for (const item of validatedPayloads) {
    let destStat: fs.Stats | null = null;
    try {
      destStat = fs.lstatSync(item.destPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        const msg = formatUnknownError(err);
        failureReasons.push(`Cannot inspect screenshot destination "${item.destPath}": ${msg}`);
        return { files: [], failureReasons };
      }
    }
    if (destStat !== null && (destStat.isSymbolicLink() || !destStat.isFile())) {
      failureReasons.push(
        `Refusing to overwrite symlink or non-regular screenshot destination "${item.destPath}".`,
      );
      return { files: [], failureReasons };
    }
    existingDestFlags.push(destStat !== null);
  }

  if (validatedSignal?.aborted) {
    throw new Error('Preview smoke aborted by signal before committing screenshots.');
  }
  fs.mkdirSync(resolvedOutputDir, { recursive: true });

  const nonce = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const stagedTemps: string[] = [];
  const backups: { readonly destPath: string; readonly bakPath: string }[] = [];
  const committedNew: string[] = [];

  try {
    for (let i = 0; i < validatedPayloads.length; i += 1) {
      const item = validatedPayloads[i]!;
      const tmpPath = path.join(resolvedOutputDir, `.tmp-shot-${nonce}-${i}.png`);
      fs.writeFileSync(tmpPath, item.buf, { flag: 'wx' });
      stagedTemps.push(tmpPath);
    }
    if (validatedSignal?.aborted) {
      throw new Error('Preview smoke aborted by signal while committing screenshots.');
    }
    for (let i = 0; i < validatedPayloads.length; i += 1) {
      const item = validatedPayloads[i]!;
      const tmpPath = stagedTemps[i]!;
      if (existingDestFlags[i]) {
        const bakPath = path.join(resolvedOutputDir, `.tmp-shot-${nonce}-${i}.bak.png`);
        fs.renameSync(item.destPath, bakPath);
        backups.push({ destPath: item.destPath, bakPath });
      }
      fs.renameSync(tmpPath, item.destPath);
      committedNew.push(item.destPath);
    }
    for (const bak of backups) {
      try {
        fs.rmSync(bak.bakPath, { force: true });
      } catch {
        // Best-effort cleanup of obsolete backup after atomic commit.
      }
    }
  } catch (err: unknown) {
    const backedUpSet = new Set(backups.map((b) => b.destPath));
    for (const createdPath of committedNew) {
      if (!backedUpSet.has(createdPath)) {
        try {
          fs.rmSync(createdPath, { force: true });
        } catch {
          // Ignore rollback cleanup error.
        }
      }
    }
    for (const bak of backups) {
      try {
        fs.rmSync(bak.destPath, { force: true });
        fs.renameSync(bak.bakPath, bak.destPath);
      } catch {
        // Preserve backup on disk if rollback fails.
      }
    }
    for (const tmpPath of stagedTemps) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Ignore temp cleanup error.
      }
    }
    throw err;
  }

  const files: ScreenshotArtifactEntry[] = validatedPayloads.map((item) => ({
    kind: item.picked.kind,
    filename: item.picked.filename,
    filePath: item.destPath,
    sourceTag: item.picked.tag,
    bytes: item.buf.byteLength,
  }));
  return { files, failureReasons };
}

async function runScreenshotPass(options: {
  readonly browser: CdpBrowserClient;
  readonly baseUrl: string;
  readonly seed: number;
  readonly floors: number;
  readonly outputDir: string;
  readonly onTempDirCreated: (dir: string | null) => void;
  readonly signal?: AbortSignal;
}): Promise<ScreenshotPassReport> {
  if (options.signal?.aborted) {
    throw new Error('Preview smoke aborted by signal before screenshot pass.');
  }
  const timestamp = formatUtcTimestamp();
  const runLabel = `prod-shots-seed${options.seed}`;
  const safeLabel = runLabel.replace(/[^a-zA-Z0-9_-]/g, '_');
  const tmpRoot = resolveTmpRoot();
  fs.mkdirSync(tmpRoot, { recursive: true });
  const tmpShotDir = path.join(
    tmpRoot,
    `preview-smoke-shots-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  fs.mkdirSync(tmpShotDir, { recursive: true });
  options.onTempDirCreated(tmpShotDir);

  const failureReasons: string[] = [];
  let files: readonly ScreenshotArtifactEntry[] = [];

  try {
    const playRes = await runPlaythroughOnOrigin({
      browser: options.browser,
      baseWithTrailingSlash: `${options.baseUrl}/`,
      expectedAssetPrefix: null,
      seed: options.seed,
      floors: options.floors,
      runLabel,
      screenshotsDir: tmpShotDir,
      signal: options.signal,
    });
    if (options.signal?.aborted) {
      throw new Error('Preview smoke aborted by signal during screenshot pass.');
    }
    const { summary, canvasNonBlank, digest } = playRes;

    if (digest.httpErrors.length > 0) {
      failureReasons.push(
        `Screenshot pass had ${digest.httpErrors.length} HTTP >= 400 response(s): ${digest.httpErrors.map((e) => `${e.status} ${e.url}`).join(', ')}`,
      );
    }
    if (digest.loadingFailures.length > 0) {
      failureReasons.push(
        `Screenshot pass had ${digest.loadingFailures.length} loading failure(s): ${digest.loadingFailures.map((f) => `${f.url} (${f.errorText})`).join(', ')}`,
      );
    }
    if (!canvasNonBlank) {
      failureReasons.push('Screenshot pass canvas appeared blank.');
    }
    if (summary.errors.length > 0) {
      failureReasons.push(
        `Screenshot pass recorded ${summary.errors.length} browser error(s).`,
      );
    }
    if (summary.desyncErrors.length > 0) {
      failureReasons.push(
        `Screenshot pass recorded ${summary.desyncErrors.length} desync error(s).`,
      );
    }
    if (summary.outcome !== 'victory' && summary.outcome !== 'gameover') {
      failureReasons.push(
        `Screenshot pass ended with non-terminal outcome "${summary.outcome}".`,
      );
    }
    if (failureReasons.length === 0 && !digest.passed) {
      failureReasons.push('Screenshot pass playthrough reported passed=false.');
    }

    const { selections, missingReasons } = selectCanonicalScreenshots(
      tmpShotDir,
      safeLabel,
      timestamp,
    );
    failureReasons.push(...missingReasons);

    const committed = commitCanonicalScreenshots({
      outputDir: options.outputDir,
      selections,
      priorFailureCount: failureReasons.length,
      signal: options.signal,
    });
    files = committed.files;
    failureReasons.push(...committed.failureReasons);

    return {
      passed: failureReasons.length === 0,
      timestamp,
      outputDir: options.outputDir,
      files,
      errorCount: summary.errors.length,
      desyncErrorCount: summary.desyncErrors.length,
      failureReasons,
    };
  } finally {
    await removeDirWithRetry(tmpShotDir);
    options.onTempDirCreated(null);
  }
}

async function runExplicitDestroyLifecycleCheck(options: {
  readonly browser: CdpBrowserClient;
  readonly devBaseUrl: string;
  readonly seed: number;
  readonly floors: number;
  readonly signal?: AbortSignal;
}): Promise<DestroyLifecycleReport> {
  if (options.signal?.aborted) {
    throw new Error('Preview smoke aborted by signal before destroy lifecycle check.');
  }
  const page = await options.browser.createIsolatedPage({ width: 1280, height: 720 });
  const failureReasons: string[] = [];
  const mainEntryPrefix = `${options.devBaseUrl}/src/main.ts`;
  const destroyUrl = `${options.devBaseUrl}/?seed=${options.seed}&floors=${options.floors}`;
  let unsubFetch: (() => void) | null = null;
  let fetchEnabled = false;

  try {
    await installPassiveProbe(page);
    await page.setReducedMotionMedia(false);
    // Stub only /src/main.ts so index.html loads directly from 127.0.0.1 (preserving Loopback IP address space
    // for Vite dev HMR WebSocket under Chrome Local Network Access checks) without auto-mounting #app.
    await page.send('Fetch.enable', {
      patterns: [{ urlPattern: `${mainEntryPrefix}*`, requestStage: 'Request' }],
    });
    fetchEnabled = true;

    const stubModuleBase64 = Buffer.from('export {};\n', 'utf8').toString('base64');
    let mainEntryIntercepted = false;

    unsubFetch = page.on('Fetch.requestPaused', (params) => {
      const requestId = typeof params.requestId === 'string' ? params.requestId : '';
      if (requestId.length === 0) {
        return;
      }
      const req = params.request as { readonly url?: string } | undefined;
      const reqUrl = typeof req?.url === 'string' ? req.url : '';
      if (reqUrl === mainEntryPrefix || reqUrl.startsWith(`${mainEntryPrefix}?`)) {
        mainEntryIntercepted = true;
        void page
          .send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responsePhrase: 'OK',
            responseHeaders: [
              { name: 'Content-Type', value: 'application/javascript; charset=utf-8' },
              { name: 'Cache-Control', value: 'no-store' },
            ],
            body: stubModuleBase64,
          })
          .catch(() => {
            // Ignore if target closed while fulfilling.
          });
      } else {
        void page.send('Fetch.continueRequest', { requestId }).catch(() => {
          // Ignore if target closed while continuing.
        });
      }
    });

    await page.navigate(destroyUrl);

    unsubFetch();
    unsubFetch = null;
    await page.send('Fetch.disable');
    fetchEnabled = false;

    if (!mainEntryIntercepted) {
      failureReasons.push(
        `Fetch stub did not intercept "${mainEntryPrefix}"; index.html entry script may have drifted.`,
      );
    }

    const mounted = await page.evaluate<boolean>(
      `(async () => {
        const mod = await import('/src/scenes/index.ts');
        if (typeof mod.mountNightcodexApp !== 'function') {
          return false;
        }
        const root = document.getElementById('app');
        const handle = mod.mountNightcodexApp(root);
        if (!handle || typeof handle.destroy !== 'function') {
          return false;
        }
        window.__ncDestroyTestHandle = handle;
        return true;
      })()`,
      true,
    );

    if (!mounted) {
      failureReasons.push('Dynamic import / mountNightcodexApp(#app) failed during destroy lifecycle check.');
      const mountFailTelemetry = await collectProbeTelemetry(page);
      return {
        passed: false,
        url: destroyUrl,
        mounted: false,
        canvasNonBlankBeforeDestroy: false,
        stageShellPresentAfterDestroy: false,
        canvasCountAfterDestroy: 0,
        testRootChildCountAfterDestroy: -1,
        errors: mountFailTelemetry.errors,
        failureReasons,
      };
    }

    await waitForAppReadyAbortable(page, options.signal);
    await sleep(60);

    const preDestroyState = await page.evaluate<{
      readonly hasStageShell: boolean;
      readonly hasCanvas: boolean;
      readonly hasFloorBadge: boolean;
    }>(`(() => ({
      hasStageShell: document.querySelector('.nc-stage-shell') !== null,
      hasCanvas: document.querySelector('.nc-stage-canvas-host canvas') !== null,
      hasFloorBadge: document.querySelector('.nc-floor-badge') !== null,
    }))()`);

    const canvasNonBlankBeforeDestroy = await verifyCanvasNonBlank(page);
    if (!preDestroyState.hasStageShell || !preDestroyState.hasCanvas || !preDestroyState.hasFloorBadge) {
      failureReasons.push(
        `Destroy test mount incomplete before destroy() (shell=${String(preDestroyState.hasStageShell)}, canvas=${String(preDestroyState.hasCanvas)}, floorBadge=${String(preDestroyState.hasFloorBadge)}).`,
      );
    }
    if (!canvasNonBlankBeforeDestroy) {
      failureReasons.push('Destroy test canvas appears blank before calling handle.destroy().');
    }

    const destroyedInvoked = await page.evaluate<boolean>(`(() => {
      const h = window.__ncDestroyTestHandle;
      if (!h || typeof h.destroy !== 'function') {
        return false;
      }
      h.destroy();
      delete window.__ncDestroyTestHandle;
      return true;
    })()`);
    if (!destroyedInvoked) {
      failureReasons.push('Failed to invoke appHandle.destroy() on #app.');
    }

    // Wait 2 rAFs, then dispatch resize + keydown events to ensure zero lingering listeners throw.
    await page.evaluate<void>(
      `new Promise((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            window.dispatchEvent(new Event('resize'));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          });
        });
      })`,
      true,
    );

    await page.pressKey('ArrowRight');
    await page.pressKey('KeyC');
    await page.pressKey('Escape');
    await page.waitAnimationFrame();

    const postDestroyDom = await page.evaluate<{
      readonly stageShellPresent: boolean;
      readonly canvasCount: number;
      readonly testRootChildCount: number;
    }>(`(() => {
      const root = document.getElementById('app');
      return {
        stageShellPresent: document.querySelector('.nc-stage-shell') !== null,
        canvasCount: document.querySelectorAll('canvas').length,
        testRootChildCount: root ? root.childElementCount : -1,
      };
    })()`);

    const telemetry = await collectProbeTelemetry(page);

    if (postDestroyDom.stageShellPresent) {
      failureReasons.push('Expected document.querySelector(".nc-stage-shell") === null after handle.destroy().');
    }
    if (postDestroyDom.canvasCount !== 0) {
      failureReasons.push(
        `Expected 0 <canvas> elements after handle.destroy(), found ${postDestroyDom.canvasCount}.`,
      );
    }
    if (postDestroyDom.testRootChildCount !== 0) {
      failureReasons.push(
        `Expected #app to be empty after handle.destroy(), found childElementCount=${postDestroyDom.testRootChildCount}.`,
      );
    }
    if (telemetry.errors.length > 0) {
      failureReasons.push(
        `handle.destroy() lifecycle check recorded ${telemetry.errors.length} error(s): ${telemetry.errors.map((e) => e.message).join('; ')}`,
      );
    }

    return {
      passed: failureReasons.length === 0,
      url: destroyUrl,
      mounted,
      canvasNonBlankBeforeDestroy,
      stageShellPresentAfterDestroy: postDestroyDom.stageShellPresent,
      canvasCountAfterDestroy: postDestroyDom.canvasCount,
      testRootChildCountAfterDestroy: postDestroyDom.testRootChildCount,
      errors: telemetry.errors,
      failureReasons,
    };
  } finally {
    if (unsubFetch !== null) {
      unsubFetch();
    }
    if (fetchEnabled) {
      try {
        await page.send('Fetch.disable');
      } catch {
        // Ignore if target closed.
      }
    }
    await page.close().catch(() => {});
  }
}

function findFirstDistAssetFilename(distDir: string, emittedChunkUrls: readonly string[]): string | null {
  for (const url of emittedChunkUrls) {
    const idx = url.lastIndexOf('/assets/');
    if (idx >= 0) {
      const name = url.slice(idx + '/assets/'.length).trim();
      if (name.length > 0 && !name.includes('/')) {
        return name;
      }
    }
  }
  const assetsDir = path.join(distDir, 'assets');
  try {
    const entries = fs.readdirSync(assetsDir);
    const jsFile = entries.find((name) => name.endsWith('.js'));
    if (jsFile !== undefined) {
      return jsFile;
    }
    return entries[0] ?? null;
  } catch {
    return null;
  }
}

export async function runPreviewSmoke(
  rawOptions: PreviewSmokeRunOptions,
): Promise<PreviewSmokeReport> {
  const wallStart = performance.now();
  const rawOpts: unknown = rawOptions;
  if (!isPlainObject(rawOpts)) {
    throw new Error(
      `Invalid preview smoke options "${formatUntrustedValue(rawOpts)}" (expected plain object).`,
    );
  }
  const rawSkipDevParity: unknown = safeReadProp(
    rawOpts,
    'skipDevParity',
    'preview smoke options.skipDevParity',
  );
  if (typeof rawSkipDevParity !== 'boolean') {
    throw new Error(
      `Invalid skipDevParity "${formatUntrustedValue(rawSkipDevParity)}" (expected boolean).`,
    );
  }
  const rawJson: unknown = safeReadProp(rawOpts, 'json', 'preview smoke options.json');
  if (rawJson !== undefined && typeof rawJson !== 'boolean') {
    throw new Error(`Invalid json "${formatUntrustedValue(rawJson)}" (expected boolean).`);
  }
  const rawHelp: unknown = safeReadProp(rawOpts, 'help', 'preview smoke options.help');
  if (rawHelp !== undefined && typeof rawHelp !== 'boolean') {
    throw new Error(`Invalid help "${formatUntrustedValue(rawHelp)}" (expected boolean).`);
  }
  const externalSignal = assertOptionalAbortSignal(
    safeReadProp(rawOpts, 'signal', 'preview smoke options.signal'),
  );
  const rawRepoRoot: unknown = safeReadProp(rawOpts, 'repoRoot', 'preview smoke options.repoRoot');
  const repoRoot =
    rawRepoRoot !== undefined
      ? resolveSafePreviewRepoRoot(rawRepoRoot)
      : path.resolve(REPO_ROOT);
  const defaultDistDir = path.resolve(repoRoot, 'dist');

  let resolvedArchivePath: string | null = null;
  const rawArchivePath: unknown = safeReadProp(
    rawOpts,
    'archivePath',
    'preview smoke options.archivePath',
  );
  if (rawArchivePath !== undefined && rawArchivePath !== null) {
    resolvedArchivePath = assertSafePreviewPath(
      rawArchivePath,
      'archivePath',
      'file path',
      repoRoot,
    );
  }

  let resolvedSha256FilePath: string | null = null;
  const rawSha256FilePath: unknown = safeReadProp(
    rawOpts,
    'sha256FilePath',
    'preview smoke options.sha256FilePath',
  );
  if (rawSha256FilePath !== undefined && rawSha256FilePath !== null) {
    if (resolvedArchivePath === null) {
      throw new Error('Option sha256FilePath is only valid when archivePath is also specified.');
    }
    resolvedSha256FilePath = assertSafePreviewPath(
      rawSha256FilePath,
      'sha256FilePath',
      'file path',
      repoRoot,
    );
  }

  const rawDistDir: unknown = safeReadProp(rawOpts, 'distDir', 'preview smoke options.distDir');
  const distDir =
    rawDistDir !== undefined
      ? assertSafePreviewPath(rawDistDir, 'distDir', 'directory path', repoRoot)
      : defaultDistDir;
  if (
    resolvedArchivePath !== null &&
    rawDistDir !== undefined &&
    !pathsEqual(distDir, defaultDistDir)
  ) {
    throw new Error(
      `Invalid options: cannot combine archivePath "${resolvedArchivePath}" with custom distDir "${distDir}".`,
    );
  }

  if (resolvedArchivePath === null) {
    const distAncestorCheck = findForbiddenSymlinkAncestor(distDir);
    if (distAncestorCheck.kind === 'symlink') {
      throw new Error(
        `Invalid distDir "${distDir}": traverses forbidden symlink ancestor "${distAncestorCheck.ancestor}".`,
      );
    }
    if (distAncestorCheck.kind === 'error') {
      throw new Error(
        `Invalid distDir "${distDir}": failed to inspect ancestor "${distAncestorCheck.ancestor}": ${distAncestorCheck.message}`,
      );
    }
  } else {
    const archiveAncestorCheck = findForbiddenSymlinkAncestor(resolvedArchivePath);
    if (archiveAncestorCheck.kind === 'symlink') {
      throw new Error(
        `Invalid archivePath "${resolvedArchivePath}": traverses forbidden symlink ancestor "${archiveAncestorCheck.ancestor}".`,
      );
    }
    if (archiveAncestorCheck.kind === 'error') {
      throw new Error(
        `Invalid archivePath "${resolvedArchivePath}": failed to inspect ancestor "${archiveAncestorCheck.ancestor}": ${archiveAncestorCheck.message}`,
      );
    }
    const effectiveShaPath = resolvedSha256FilePath ?? `${resolvedArchivePath}.sha256`;
    if (!pathsEqual(path.dirname(effectiveShaPath), path.dirname(resolvedArchivePath))) {
      const shaAncestorCheck = findForbiddenSymlinkAncestor(effectiveShaPath);
      if (shaAncestorCheck.kind === 'symlink') {
        throw new Error(
          `Invalid sha256FilePath "${effectiveShaPath}": traverses forbidden symlink ancestor "${shaAncestorCheck.ancestor}".`,
        );
      }
      if (shaAncestorCheck.kind === 'error') {
        throw new Error(
          `Invalid sha256FilePath "${effectiveShaPath}": failed to inspect ancestor "${shaAncestorCheck.ancestor}": ${shaAncestorCheck.message}`,
        );
      }
    }
  }

  let resolvedScreenshotsDir: string | null = null;
  let canonicalScreenshotsDir: string | null = null;
  const rawScreenshotsDir: unknown = safeReadProp(
    rawOpts,
    'screenshotsDir',
    'preview smoke options.screenshotsDir',
  );
  if (rawScreenshotsDir !== null) {
    resolvedScreenshotsDir = assertSafePreviewPath(
      rawScreenshotsDir,
      'screenshotsDir',
      'directory path',
      repoRoot,
    );
    const shotAncestorCheck = findForbiddenSymlinkAncestor(resolvedScreenshotsDir);
    if (shotAncestorCheck.kind === 'symlink') {
      throw new Error(
        `Invalid screenshotsDir "${resolvedScreenshotsDir}": traverses forbidden symlink ancestor "${shotAncestorCheck.ancestor}".`,
      );
    }
    if (shotAncestorCheck.kind === 'error') {
      throw new Error(
        `Invalid screenshotsDir "${resolvedScreenshotsDir}": failed to inspect ancestor "${shotAncestorCheck.ancestor}": ${shotAncestorCheck.message}`,
      );
    }
    let shotStat: fs.Stats | null = null;
    try {
      shotStat = fs.lstatSync(resolvedScreenshotsDir);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        const msg = formatSafeUnknownError(err);
        throw new Error(`Invalid screenshotsDir "${resolvedScreenshotsDir}": ${msg}`);
      }
    }
    if (shotStat !== null && (shotStat.isSymbolicLink() || !shotStat.isDirectory())) {
      throw new Error(
        `Invalid screenshotsDir "${resolvedScreenshotsDir}": path already exists and is not a regular directory.`,
      );
    }
    try {
      canonicalScreenshotsDir = resolveCanonicalThroughExistingAncestor(resolvedScreenshotsDir);
    } catch (err: unknown) {
      const msg = formatSafeUnknownError(err);
      throw new Error(`Invalid screenshotsDir "${resolvedScreenshotsDir}": ${msg}`);
    }
    if (resolvedArchivePath === null) {
      let canonicalDistDir: string;
      try {
        canonicalDistDir = resolveCanonicalThroughExistingAncestor(distDir);
      } catch (err: unknown) {
        const msg = formatSafeUnknownError(err);
        throw new Error(`Invalid distDir "${distDir}": ${msg}`);
      }
      if (isSameOrSubpath(canonicalDistDir, canonicalScreenshotsDir)) {
        throw new Error(
          `Invalid screenshotsDir "${resolvedScreenshotsDir}": refusing to write screenshots inside distDir "${distDir}".`,
        );
      }
    } else {
      let canonicalArchivePath: string | null = null;
      try {
        canonicalArchivePath = resolveCanonicalThroughExistingAncestor(resolvedArchivePath);
      } catch {
        canonicalArchivePath = null;
      }
      if (
        canonicalArchivePath !== null &&
        isSameOrSubpath(canonicalArchivePath, canonicalScreenshotsDir)
      ) {
        throw new Error(
          `Invalid screenshotsDir "${resolvedScreenshotsDir}": refusing to overlap archivePath "${resolvedArchivePath}".`,
        );
      }
      const effectiveSha256Path = resolvedSha256FilePath ?? `${resolvedArchivePath}.sha256`;
      let canonicalSha256Path: string | null = null;
      try {
        canonicalSha256Path = resolveCanonicalThroughExistingAncestor(effectiveSha256Path);
      } catch {
        canonicalSha256Path = null;
      }
      if (
        canonicalSha256Path !== null &&
        isSameOrSubpath(canonicalSha256Path, canonicalScreenshotsDir)
      ) {
        throw new Error(
          `Invalid screenshotsDir "${resolvedScreenshotsDir}": refusing to overlap sha256FilePath "${effectiveSha256Path}".`,
        );
      }
    }
  }

  const rawPortVal: unknown = safeReadProp(rawOpts, 'port', 'preview smoke options.port');
  const rawSeedVal: unknown = safeReadProp(rawOpts, 'seed', 'preview smoke options.seed');
  const rawFloorsVal: unknown = safeReadProp(rawOpts, 'floors', 'preview smoke options.floors');
  const rawSubpathVal: unknown = safeReadProp(rawOpts, 'subpath', 'preview smoke options.subpath');

  if (
    typeof rawPortVal !== 'number' ||
    !Number.isSafeInteger(rawPortVal) ||
    rawPortVal < 1024 ||
    rawPortVal > 65535
  ) {
    throw new Error(
      `Invalid port "${formatUntrustedValue(rawPortVal)}" (expected integer in [1024, 65535]).`,
    );
  }
  if (typeof rawSeedVal !== 'number' || !Number.isSafeInteger(rawSeedVal) || rawSeedVal < 0) {
    throw new Error(
      `Invalid seed "${formatUntrustedValue(rawSeedVal)}" (expected non-negative safe integer).`,
    );
  }
  if (
    typeof rawFloorsVal !== 'number' ||
    !Number.isSafeInteger(rawFloorsVal) ||
    rawFloorsVal < 1 ||
    rawFloorsVal > 5
  ) {
    throw new Error(
      `Invalid floors "${formatUntrustedValue(rawFloorsVal)}" (expected integer in [1, 5]).`,
    );
  }
  if (typeof rawSubpathVal !== 'string' || !isValidSubpathPrefix(rawSubpathVal)) {
    throw new Error(
      `Invalid subpath "${formatUntrustedValue(rawSubpathVal)}" (must start and end with "/", contain at least one path segment, and contain no "..").`,
    );
  }

  const options: PreviewSmokeOptions = {
    repoRoot,
    distDir,
    port: rawPortVal,
    seed: rawSeedVal,
    floors: rawFloorsVal,
    subpath: rawSubpathVal,
    screenshotsDir: resolvedScreenshotsDir,
    skipDevParity: rawSkipDevParity,
    json: rawJson ?? false,
    help: rawHelp ?? false,
    ...(resolvedArchivePath !== null ? { archivePath: resolvedArchivePath } : {}),
    ...(resolvedSha256FilePath !== null ? { sha256FilePath: resolvedSha256FilePath } : {}),
  };

  if (resolvedArchivePath === null) {
    let distDirStat: fs.Stats | null = null;
    try {
      distDirStat = fs.lstatSync(options.distDir);
    } catch {
      distDirStat = null;
    }
    if (distDirStat === null) {
      throw new Error(
        `Missing production bundle entry "${path.join(options.distDir, 'index.html')}". Run "npm run build:release" before running preview smoke.`,
      );
    }
    if (distDirStat.isSymbolicLink() || !distDirStat.isDirectory()) {
      throw new Error(
        `Invalid distDir "${options.distDir}": must be a regular directory (symlinks are forbidden).`,
      );
    }

    const distIndexPath = path.join(options.distDir, 'index.html');
    let indexStat: fs.Stats | null = null;
    try {
      indexStat = fs.lstatSync(distIndexPath);
    } catch {
      indexStat = null;
    }
    if (indexStat === null || indexStat.isSymbolicLink() || !indexStat.isFile()) {
      throw new Error(
        `Missing production bundle entry "${distIndexPath}". Run "npm run build:release" before running preview smoke.`,
      );
    }
  }

  const abortController = new AbortController();
  let aborted = false;
  let currentStage = 'initialization';

  let activeChrome: ManagedChromeHandle | null = null;
  let activePreview: ViteServerHandle | null = null;
  let activeSubpathServer: SubpathServerHandle | null = null;
  let activeViteDev: ViteServerHandle | null = null;
  let activeTempShotDir: string | null = null;
  let activeArchiveHandle: ExtractedReleaseArchiveHandle | null = null;

  let pendingChromeLaunch: Promise<ManagedChromeHandle> | null = null;
  let pendingPreviewLaunch: Promise<ViteServerHandle> | null = null;
  let pendingSubpathLaunch: Promise<SubpathServerHandle> | null = null;
  let pendingViteDevLaunch: Promise<ViteServerHandle> | null = null;
  let pendingScreenshotPass: Promise<ScreenshotPassReport> | null = null;
  let pendingArchiveExtract: Promise<ExtractedReleaseArchiveHandle> | null = null;

  let activeCleanupRun: Promise<void> | null = null;
  const hasHandlesToClean = (): boolean =>
    pendingChromeLaunch !== null ||
    pendingPreviewLaunch !== null ||
    pendingSubpathLaunch !== null ||
    pendingViteDevLaunch !== null ||
    pendingScreenshotPass !== null ||
    pendingArchiveExtract !== null ||
    activeChrome !== null ||
    activePreview !== null ||
    activeSubpathServer !== null ||
    activeViteDev !== null ||
    activeTempShotDir !== null ||
    activeArchiveHandle !== null;

  const cleanup = async (): Promise<void> => {
    while (activeCleanupRun !== null || hasHandlesToClean()) {
      if (activeCleanupRun !== null) {
        await activeCleanupRun;
        continue;
      }
      activeCleanupRun = (async () => {
        const pendingChrome = pendingChromeLaunch;
        const pendingPreview = pendingPreviewLaunch;
        const pendingSubpath = pendingSubpathLaunch;
        const pendingDev = pendingViteDevLaunch;
        const pendingArchive = pendingArchiveExtract;
        pendingChromeLaunch = null;
        pendingPreviewLaunch = null;
        pendingSubpathLaunch = null;
        pendingViteDevLaunch = null;
        pendingArchiveExtract = null;

        let resolvedChrome: ManagedChromeHandle | null = null;
        let resolvedPreview: ViteServerHandle | null = null;
        let resolvedSubpath: SubpathServerHandle | null = null;
        let resolvedDev: ViteServerHandle | null = null;
        let resolvedArchive: ExtractedReleaseArchiveHandle | null = null;

        if (pendingChrome !== null) {
          try {
            resolvedChrome = await pendingChrome;
          } catch {
            // Launch failed and cleaned itself up.
          }
        }
        if (pendingPreview !== null) {
          try {
            resolvedPreview = await pendingPreview;
          } catch {
            // Launch failed and cleaned itself up.
          }
        }
        if (pendingSubpath !== null) {
          try {
            resolvedSubpath = await pendingSubpath;
          } catch {
            // Launch failed and cleaned itself up.
          }
        }
        if (pendingDev !== null) {
          try {
            resolvedDev = await pendingDev;
          } catch {
            // Launch failed and cleaned itself up.
          }
        }
        if (pendingArchive !== null) {
          try {
            resolvedArchive = await pendingArchive;
          } catch {
            // Extraction failed and cleaned up its temp dir.
          }
        }

        const chromeToClose = activeChrome ?? resolvedChrome;
        const previewToStop = activePreview ?? resolvedPreview;
        const subpathToStop = activeSubpathServer ?? resolvedSubpath;
        const devToStop = activeViteDev ?? resolvedDev;
        const shotPassToAwait = pendingScreenshotPass;
        const archiveToClean = activeArchiveHandle ?? resolvedArchive;

        activeChrome = null;
        activePreview = null;
        activeSubpathServer = null;
        activeViteDev = null;
        pendingScreenshotPass = null;
        activeArchiveHandle = null;

        // Shut down Chrome & HTTP servers first so file locks on temp/extracted directories are released.
        await Promise.allSettled([
          chromeToClose !== null ? chromeToClose.close() : Promise.resolve(),
          previewToStop !== null ? previewToStop.stop() : Promise.resolve(),
          subpathToStop !== null ? subpathToStop.stop() : Promise.resolve(),
          devToStop !== null ? devToStop.stop() : Promise.resolve(),
        ]);

        // Wait for any detached screenshot pass to finish its finally block before removing tmpShotDir or extracted archive dir.
        if (shotPassToAwait !== null) {
          try {
            await shotPassToAwait;
          } catch {
            // Screenshot pass aborted or failed and cleaned up.
          }
        }

        const tmpShotToRemove = activeTempShotDir;
        activeTempShotDir = null;
        await Promise.allSettled([
          tmpShotToRemove !== null ? removeDirWithRetry(tmpShotToRemove) : Promise.resolve(),
          archiveToClean !== null ? archiveToClean.cleanup() : Promise.resolve(),
        ]);
      })();
      try {
        await activeCleanupRun;
      } finally {
        activeCleanupRun = null;
      }
    }
  };

  const onExternalAbort = (): void => {
    aborted = true;
    abortController.abort();
    // Immediately tear down active Chrome & server handles so long-running browser stages unblock promptly.
    void cleanup();
  };
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const checkAborted = (stage: string): void => {
    currentStage = stage;
    if (aborted || abortController.signal.aborted) {
      throw new Error(`Preview smoke aborted by signal during ${stage}.`);
    }
  };

  try {
    checkAborted('initialization');

    let activeDistDir = options.distDir;
    let archiveInfo: PreviewSmokeArchiveInfo | null = null;
    if (resolvedArchivePath !== null) {
      currentStage = 'archive verification and extraction';
      pendingArchiveExtract = extractVerifiedReleaseArchiveToTempDir({
        archivePath: resolvedArchivePath,
        sha256FilePath: resolvedSha256FilePath,
        signal: abortController.signal,
      });
      const extracted = await pendingArchiveExtract;
      pendingArchiveExtract = null;
      activeArchiveHandle = extracted;
      checkAborted('archive extraction');

      activeDistDir = extracted.extractedDir;
      archiveInfo = {
        archivePath: extracted.archivePath,
        sha256FilePath: extracted.sha256FilePath,
        archiveSha256: extracted.archiveSha256,
        aggregateSha256: extracted.aggregateSha256,
        fileCount: extracted.fileCount,
      };

      const canonicalExtractedDir = resolveCanonicalThroughExistingAncestor(activeDistDir);
      const canonicalArchiveParent = resolveCanonicalThroughExistingAncestor(
        path.dirname(extracted.archivePath),
      );
      const canonicalShaParent = resolveCanonicalThroughExistingAncestor(
        path.dirname(extracted.sha256FilePath),
      );
      if (
        isSameOrSubpath(canonicalExtractedDir, canonicalArchiveParent) ||
        isSameOrSubpath(canonicalExtractedDir, canonicalShaParent)
      ) {
        throw new Error(
          `Extracted archive directory "${activeDistDir}" unexpectedly overlaps archive or checksum parent directory.`,
        );
      }
      if (canonicalScreenshotsDir !== null && options.screenshotsDir !== null) {
        if (
          isSameOrSubpath(canonicalExtractedDir, canonicalScreenshotsDir) ||
          isSameOrSubpath(canonicalScreenshotsDir, canonicalExtractedDir)
        ) {
          throw new Error(
            `Invalid screenshotsDir "${options.screenshotsDir}": refusing to overlap extracted archive directory "${activeDistDir}".`,
          );
        }
      }

      const extractedIndexPath = path.join(activeDistDir, 'index.html');
      let extractedIndexStat: fs.Stats | null = null;
      try {
        extractedIndexStat = fs.lstatSync(extractedIndexPath);
      } catch {
        extractedIndexStat = null;
      }
      if (
        extractedIndexStat === null ||
        extractedIndexStat.isSymbolicLink() ||
        !extractedIndexStat.isFile()
      ) {
        throw new Error(
          `Extracted archive is missing regular production entry "${extractedIndexPath}".`,
        );
      }
      checkAborted('archive extraction verification');
    }

    pendingChromeLaunch = launchManagedChrome({
      disableGpu: true,
      signal: abortController.signal,
    });
    const launchedChrome = await pendingChromeLaunch;
    pendingChromeLaunch = null;
    activeChrome = launchedChrome;
    checkAborted('Chrome launch');

    const baseEnvironment = resolvePlaytestEnvironment({
      repoRoot: options.repoRoot,
      chromeVersion: activeChrome.chromeVersion,
      gpuDisabled: activeChrome.gpuDisabled,
      viewport: '1280x720',
      devicePixelRatio: 1,
    });

    // -------------------------------------------------------------------------
    // Step 1: Root `vite preview` at http://127.0.0.1:<port>/
    // -------------------------------------------------------------------------
    pendingPreviewLaunch = startVitePreviewServer({
      repoRoot: options.repoRoot,
      distDir: activeDistDir,
      port: options.port,
      signal: abortController.signal,
    });
    const startedPreview = await pendingPreviewLaunch;
    pendingPreviewLaunch = null;
    activePreview = startedPreview;
    checkAborted('vite preview startup');

    const rootFailureReasons: string[] = [];

    currentStage = 'Step 1 smoke check';
    const rootSmoke = await raceWithAbort(
      runRootSmokePage({
        browser: activeChrome.browser,
        baseUrl: activePreview.url,
        seed: options.seed,
        floors: options.floors,
        signal: abortController.signal,
      }),
      abortController.signal,
      currentStage,
    );
    rootFailureReasons.push(...rootSmoke.failureReasons);
    checkAborted('Step 1 smoke check');

    currentStage = 'Step 1 playthrough';
    const rootExpectedAssetPrefix = `${activePreview.url}/assets/`;
    const rootPlayRes = await raceWithAbort(
      runPlaythroughOnOrigin({
        browser: activeChrome.browser,
        baseWithTrailingSlash: `${activePreview.url}/`,
        expectedAssetPrefix: rootExpectedAssetPrefix,
        seed: options.seed,
        floors: options.floors,
        runLabel: `prod-root-seed${options.seed}`,
        screenshotsDir: null,
        signal: abortController.signal,
      }),
      abortController.signal,
      currentStage,
    );
    const prodRootRun = rootPlayRes.digest;
    rootFailureReasons.push(
      ...evaluatePlaythroughStageFailures({
        stageLabel: 'Step 1 playthrough',
        expectedAssetPrefix: rootExpectedAssetPrefix,
        digest: prodRootRun,
        canvasNonBlank: rootPlayRes.canvasNonBlank,
        wrongPrefixAssetUrls: rootPlayRes.wrongPrefixAssetUrls,
        non200AssetUrls: rootPlayRes.non200AssetUrls,
        jsChunkCount: rootPlayRes.jsChunkCount,
        cssChunkCount: rootPlayRes.cssChunkCount,
      }),
    );
    checkAborted('Step 1 playthrough');

    let screenshotReport: ScreenshotPassReport | null = null;
    if (options.screenshotsDir !== null) {
      currentStage = 'Step 1 screenshot pass';
      const shotPromise = runScreenshotPass({
        browser: activeChrome.browser,
        baseUrl: activePreview.url,
        seed: options.seed,
        floors: options.floors,
        outputDir: options.screenshotsDir,
        onTempDirCreated: (dir) => {
          activeTempShotDir = dir;
        },
        signal: abortController.signal,
      });
      pendingScreenshotPass = shotPromise;
      try {
        screenshotReport = await raceWithAbort(
          shotPromise,
          abortController.signal,
          currentStage,
        );
      } finally {
        if (pendingScreenshotPass === shotPromise && !aborted && !abortController.signal.aborted) {
          pendingScreenshotPass = null;
        }
      }
      rootFailureReasons.push(...screenshotReport.failureReasons);
      checkAborted('Step 1 screenshot pass');
    }

    await activePreview.stop();
    activePreview = null;
    await waitForPortFree(options.port, 5000, abortController.signal);
    checkAborted('Step 1 preview shutdown');

    // -------------------------------------------------------------------------
    // Step 2: Subpath static server at http://127.0.0.1:<port><subpath>
    // -------------------------------------------------------------------------
    pendingSubpathLaunch = startSubpathStaticServer({
      distDir: activeDistDir,
      subpathPrefix: options.subpath,
      port: options.port,
      signal: abortController.signal,
    });
    const subpathServer = await pendingSubpathLaunch;
    pendingSubpathLaunch = null;
    activeSubpathServer = subpathServer;
    checkAborted('Step 2 subpath server startup');

    const subpathFailureReasons: string[] = [];

    const sampleAssetName = findFirstDistAssetFilename(activeDistDir, prodRootRun.emittedChunkUrls);
    let rootAsset404Verified = false;
    let rootIndex404Verified = false;
    try {
      const rootIndexRes = await fetch(`http://127.0.0.1:${options.port}/`, {
        signal: AbortSignal.any([AbortSignal.timeout(3000), abortController.signal]),
      });
      try {
        rootIndex404Verified = rootIndexRes.status === 404;
        if (!rootIndex404Verified) {
          subpathFailureReasons.push(
            `Subpath server expected HTTP 404 on root "/", got ${rootIndexRes.status}.`,
          );
        }
      } finally {
        await rootIndexRes.body?.cancel().catch(() => {});
      }
      const probeAssetPath =
        sampleAssetName !== null ? `/assets/${sampleAssetName}` : '/assets/index.js';
      const rootAssetRes = await fetch(`http://127.0.0.1:${options.port}${probeAssetPath}`, {
        signal: AbortSignal.any([AbortSignal.timeout(3000), abortController.signal]),
      });
      try {
        rootAsset404Verified = rootAssetRes.status === 404;
        if (!rootAsset404Verified) {
          subpathFailureReasons.push(
            `Subpath server expected HTTP 404 on root "${probeAssetPath}", got ${rootAssetRes.status}.`,
          );
        }
      } finally {
        await rootAssetRes.body?.cancel().catch(() => {});
      }
    } catch (err: unknown) {
      checkAborted('Step 2 root 404 probe');
      const msg = formatSafeUnknownError(err);
      subpathFailureReasons.push(`Failed to probe root 404 isolation on subpath server: ${msg}`);
    }
    checkAborted('Step 2 root 404 probe');

    currentStage = 'Step 2 subpath playthrough';
    const subpathExpectedAssetPrefix = `${subpathServer.url}assets/`;
    const subpathPlayRes = await raceWithAbort(
      runPlaythroughOnOrigin({
        browser: activeChrome.browser,
        baseWithTrailingSlash: subpathServer.url,
        expectedAssetPrefix: subpathExpectedAssetPrefix,
        seed: options.seed,
        floors: options.floors,
        runLabel: `prod-subpath-seed${options.seed}`,
        screenshotsDir: null,
        signal: abortController.signal,
      }),
      abortController.signal,
      currentStage,
    );
    const subpathRun = subpathPlayRes.digest;
    subpathFailureReasons.push(
      ...evaluatePlaythroughStageFailures({
        stageLabel: 'Step 2 subpath run',
        expectedAssetPrefix: subpathExpectedAssetPrefix,
        digest: subpathRun,
        canvasNonBlank: subpathPlayRes.canvasNonBlank,
        wrongPrefixAssetUrls: subpathPlayRes.wrongPrefixAssetUrls,
        non200AssetUrls: subpathPlayRes.non200AssetUrls,
        jsChunkCount: subpathPlayRes.jsChunkCount,
        cssChunkCount: subpathPlayRes.cssChunkCount,
      }),
    );

    const subpathParity = comparePreviewPlaythroughParity(prodRootRun, subpathRun);
    if (!subpathParity.passed) {
      subpathFailureReasons.push(
        `Subpath vs Root Preview parity mismatch: ${subpathParity.diffs.join('; ')}`,
      );
    }

    await subpathServer.stop();
    activeSubpathServer = null;
    await waitForPortFree(options.port, 5000, abortController.signal);
    checkAborted('Step 2 subpath verification');

    const subpathReport: SubpathVerificationReport = {
      ok: subpathFailureReasons.length === 0,
      url: subpathServer.url,
      subpathPrefix: options.subpath,
      rootAsset404Verified,
      rootIndex404Verified,
      canvasNonBlank: subpathPlayRes.canvasNonBlank,
      playthrough: subpathRun,
      parityVsRootPreview: subpathParity,
      failureReasons: subpathFailureReasons,
    };

    // -------------------------------------------------------------------------
    // Step 3: (unless --skip-dev-parity) `vite dev` parity + appHandle.destroy()
    // -------------------------------------------------------------------------
    let devParityReport: DevParityVerificationReport | null = null;
    if (!options.skipDevParity) {
      checkAborted('Step 3 vite dev startup');
      pendingViteDevLaunch = startViteDevServer({
        repoRoot: options.repoRoot,
        port: options.port,
        signal: abortController.signal,
      });
      const startedDev = await pendingViteDevLaunch;
      pendingViteDevLaunch = null;
      activeViteDev = startedDev;
      checkAborted('Step 3 vite dev startup');

      const devFailureReasons: string[] = [];

      currentStage = 'Step 3 dev parity playthrough';
      const devPlayRes = await raceWithAbort(
        runPlaythroughOnOrigin({
          browser: activeChrome.browser,
          baseWithTrailingSlash: `${activeViteDev.url}/`,
          expectedAssetPrefix: null,
          seed: options.seed,
          floors: options.floors,
          runLabel: `dev-seed${options.seed}`,
          screenshotsDir: null,
          signal: abortController.signal,
        }),
        abortController.signal,
        currentStage,
      );
      const devRun = devPlayRes.digest;
      devFailureReasons.push(
        ...evaluatePlaythroughStageFailures({
          stageLabel: 'Step 3 vite dev playthrough',
          expectedAssetPrefix: null,
          digest: devRun,
          canvasNonBlank: devPlayRes.canvasNonBlank,
          wrongPrefixAssetUrls: [],
          non200AssetUrls: [],
          jsChunkCount: 0,
          cssChunkCount: 0,
        }),
      );

      const parityVsRootPreview = comparePreviewPlaythroughParity(prodRootRun, devRun);
      if (!parityVsRootPreview.passed) {
        devFailureReasons.push(
          `Dev vs Root Preview parity mismatch: ${parityVsRootPreview.diffs.join('; ')}`,
        );
      }
      const parityVsSubpath = comparePreviewPlaythroughParity(subpathRun, devRun);
      if (!parityVsSubpath.passed) {
        devFailureReasons.push(
          `Dev vs Subpath parity mismatch: ${parityVsSubpath.diffs.join('; ')}`,
        );
      }
      checkAborted('Step 3 dev parity playthrough');

      currentStage = 'Step 3 destroy lifecycle check';
      const destroyLifecycle = await raceWithAbort(
        runExplicitDestroyLifecycleCheck({
          browser: activeChrome.browser,
          devBaseUrl: activeViteDev.url,
          seed: options.seed,
          floors: options.floors,
          signal: abortController.signal,
        }),
        abortController.signal,
        currentStage,
      );
      devFailureReasons.push(...destroyLifecycle.failureReasons);

      await activeViteDev.stop();
      activeViteDev = null;
      await waitForPortFree(options.port, 5000, abortController.signal);
      checkAborted('Step 3 dev shutdown');

      devParityReport = {
        ok: devFailureReasons.length === 0,
        url: `${startedDev.url}/`,
        playthrough: devRun,
        parityVsRootPreview,
        parityVsSubpath,
        destroyLifecycle,
        failureReasons: devFailureReasons,
      };
    }

    checkAborted('report finalization');

    const measuredHzCandidates = [
      prodRootRun.framePacing.effectiveHz,
      subpathRun.framePacing.effectiveHz,
      ...(devParityReport !== null ? [devParityReport.playthrough.framePacing.effectiveHz] : []),
    ].filter((hz) => Number.isFinite(hz) && hz > 0);
    const environment = attachMeasuredHzToEnvironment(
      baseEnvironment,
      measuredHzCandidates.length > 0 ? Math.min(...measuredHzCandidates) : null,
    );

    const allFailureReasons = [
      ...rootFailureReasons,
      ...subpathReport.failureReasons,
      ...(devParityReport !== null ? devParityReport.failureReasons : []),
    ];

    return {
      ok: allFailureReasons.length === 0,
      environment,
      options: {
        port: options.port,
        seed: options.seed,
        floors: options.floors,
        subpath: options.subpath,
        distDir: activeDistDir,
        screenshotsDir: options.screenshotsDir,
        skipDevParity: options.skipDevParity,
        ...(archiveInfo !== null
          ? {
              archivePath: archiveInfo.archivePath,
              sha256FilePath: archiveInfo.sha256FilePath,
            }
          : {}),
      },
      archive: archiveInfo,
      rootPreview: {
        ok: rootFailureReasons.length === 0,
        url: `http://127.0.0.1:${options.port}/`,
        smoke: rootSmoke,
        playthrough: prodRootRun,
        screenshots: screenshotReport,
        failureReasons: rootFailureReasons,
      },
      subpath: subpathReport,
      devParitySkipped: options.skipDevParity,
      devParity: devParityReport,
      wallDurationMs: roundMs(performance.now() - wallStart),
      failureReasons: allFailureReasons,
    };
  } catch (err: unknown) {
    if (aborted || abortController.signal.aborted) {
      throw new Error(`Preview smoke aborted by signal during ${currentStage}.`);
    }
    throw err;
  } finally {
    if (externalSignal !== undefined) {
      try {
        externalSignal.removeEventListener('abort', onExternalAbort);
      } catch {
        // Ignore teardown listener removal errors on custom AbortSignal implementations so cleanup() always runs.
      }
    }
    await cleanup();
  }
}

export function formatPreviewSmokeUsage(): string {
  return [
    'Usage: node --import ./tools/balance/ts-loader.mjs tools/release/preview-smoke.ts [options]',
    '',
    'Options:',
    `  --port <number>            Local server port (default: ${DEFAULT_PREVIEW_SMOKE_PORT}, integer 1024..65535)`,
    `  --seed <number>            Deterministic run seed (default: ${DEFAULT_PREVIEW_SMOKE_SEED}, non-negative integer)`,
    `  --floors <number>          Dungeon floor count (default: ${DEFAULT_PREVIEW_SMOKE_FLOORS}, integer 1..5)`,
    `  --subpath <path>           Subpath mount prefix (default: ${DEFAULT_PREVIEW_SMOKE_SUBPATH}, must start & end with "/")`,
    '  --archive <file.tar.gz>    Verify & extract a packaged release .tar.gz into an isolated temp dir before smoking',
    '  --sha256-file <path>       Optional explicit .sha256 checksum file for --archive (default: <archive>.sha256)',
    '  --screenshots-dir <path>   Optional output dir for 3 timestamped PNGs (prod-explore/battle/final)',
    '  --skip-dev-parity          Skip Step 3 (vite dev parity & appHandle.destroy() check)',
    '  --json                     Emit machine-readable JSON report to stdout',
    '  -h, --help                 Show this help message',
  ].join('\n');
}

const VALUE_TAKING_PREVIEW_SMOKE_FLAGS: ReadonlySet<string> = new Set([
  '--port',
  '--seed',
  '--floors',
  '--subpath',
  '--archive',
  '--sha256-file',
  '--screenshots-dir',
]);

function assertPreviewSmokePlainObject(
  value: unknown,
  label: string,
): Readonly<Record<string, unknown>> {
  if (!isPlainObject(value)) {
    throw new Error(
      `Invalid preview smoke report.${label} "${formatUntrustedValue(value)}" (expected plain object).`,
    );
  }
  return value;
}

function assertPreviewSmokeDenseArray(value: unknown, label: string): readonly unknown[] {
  return safeReadDenseArray(value, `preview smoke report.${label}`);
}

function readPreviewSmokeProp(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  label: string,
): unknown {
  return safeReadProp(obj, key, `preview smoke report.${label}`);
}

export function formatPreviewSmokeHumanReport(report: PreviewSmokeReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid preview smoke report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = readPreviewSmokeProp(rawReport, 'ok', 'ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid preview smoke report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const env = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rawReport, 'environment', 'environment'),
    'environment',
  );
  const optionsObj = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rawReport, 'options', 'options'),
    'options',
  );
  const rootPreview = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rawReport, 'rootPreview', 'rootPreview'),
    'rootPreview',
  );
  const rawRootPreviewOk = readPreviewSmokeProp(rootPreview, 'ok', 'rootPreview.ok');
  if (typeof rawRootPreviewOk !== 'boolean') {
    throw new Error(
      `Invalid preview smoke report.rootPreview.ok "${formatUntrustedValue(rawRootPreviewOk)}" (expected boolean).`,
    );
  }
  const smoke = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rootPreview, 'smoke', 'rootPreview.smoke'),
    'rootPreview.smoke',
  );
  const rootRun = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rootPreview, 'playthrough', 'rootPreview.playthrough'),
    'rootPreview.playthrough',
  );
  const rootFramePacing = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rootRun, 'framePacing', 'rootPreview.playthrough.framePacing'),
    'rootPreview.playthrough.framePacing',
  );
  const rootLongTasks = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rootRun, 'longTasks', 'rootPreview.playthrough.longTasks'),
    'rootPreview.playthrough.longTasks',
  );
  const smokeHttpErrors = assertPreviewSmokeDenseArray(
    readPreviewSmokeProp(smoke, 'httpErrors', 'rootPreview.smoke.httpErrors'),
    'rootPreview.smoke.httpErrors',
  );
  const smokeLoadFailures = assertPreviewSmokeDenseArray(
    readPreviewSmokeProp(smoke, 'loadingFailures', 'rootPreview.smoke.loadingFailures'),
    'rootPreview.smoke.loadingFailures',
  );
  const smokeResizeRaw = assertPreviewSmokeDenseArray(
    readPreviewSmokeProp(smoke, 'resizeChecks', 'rootPreview.smoke.resizeChecks'),
    'rootPreview.smoke.resizeChecks',
  );
  let smokeResizePassed = 0;
  for (let i = 0; i < smokeResizeRaw.length; i += 1) {
    const r = assertPreviewSmokePlainObject(
      smokeResizeRaw[i],
      `rootPreview.smoke.resizeChecks[${i}]`,
    );
    const rawResizePassed = readPreviewSmokeProp(
      r,
      'passed',
      `rootPreview.smoke.resizeChecks[${i}].passed`,
    );
    if (typeof rawResizePassed !== 'boolean') {
      throw new Error(
        `Invalid preview smoke report.rootPreview.smoke.resizeChecks[${i}].passed "${formatUntrustedValue(rawResizePassed)}" (expected boolean).`,
      );
    }
    if (rawResizePassed) {
      smokeResizePassed += 1;
    }
  }
  const smokePagehideSave = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(smoke, 'pagehideSave', 'rootPreview.smoke.pagehideSave'),
    'rootPreview.smoke.pagehideSave',
  );
  const rawPagehidePassed = readPreviewSmokeProp(
    smokePagehideSave,
    'passed',
    'rootPreview.smoke.pagehideSave.passed',
  );
  if (typeof rawPagehidePassed !== 'boolean') {
    throw new Error(
      `Invalid preview smoke report.rootPreview.smoke.pagehideSave.passed "${formatUntrustedValue(rawPagehidePassed)}" (expected boolean).`,
    );
  }
  const rootPerfNotes = assertPreviewSmokeDenseArray(
    readPreviewSmokeProp(rootRun, 'perfBudgetNotes', 'rootPreview.playthrough.perfBudgetNotes'),
    'rootPreview.playthrough.perfBudgetNotes',
  ).map((n) => formatUntrustedValue(n));

  const rawShots = readPreviewSmokeProp(rootPreview, 'screenshots', 'rootPreview.screenshots');
  let shotsSnap: { readonly passed: boolean; readonly fileLabels: readonly string[] } | null = null;
  if (rawShots !== null && rawShots !== undefined) {
    const shotsObj = assertPreviewSmokePlainObject(rawShots, 'rootPreview.screenshots');
    const rawShotsPassed = readPreviewSmokeProp(
      shotsObj,
      'passed',
      'rootPreview.screenshots.passed',
    );
    if (typeof rawShotsPassed !== 'boolean') {
      throw new Error(
        `Invalid preview smoke report.rootPreview.screenshots.passed "${formatUntrustedValue(rawShotsPassed)}" (expected boolean).`,
      );
    }
    const rawFiles = assertPreviewSmokeDenseArray(
      readPreviewSmokeProp(shotsObj, 'files', 'rootPreview.screenshots.files'),
      'rootPreview.screenshots.files',
    );
    const fileLabels: string[] = [];
    for (let i = 0; i < rawFiles.length; i += 1) {
      const f = assertPreviewSmokePlainObject(
        rawFiles[i],
        `rootPreview.screenshots.files[${i}]`,
      );
      fileLabels.push(
        `${formatUntrustedValue(readPreviewSmokeProp(f, 'filename', `rootPreview.screenshots.files[${i}].filename`))}=${formatUntrustedValue(readPreviewSmokeProp(f, 'bytes', `rootPreview.screenshots.files[${i}].bytes`))}B`,
      );
    }
    shotsSnap = {
      passed: rawShotsPassed,
      fileLabels,
    };
  }

  const sub = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(rawReport, 'subpath', 'subpath'),
    'subpath',
  );
  const rawSubOk = readPreviewSmokeProp(sub, 'ok', 'subpath.ok');
  if (typeof rawSubOk !== 'boolean') {
    throw new Error(
      `Invalid preview smoke report.subpath.ok "${formatUntrustedValue(rawSubOk)}" (expected boolean).`,
    );
  }
  const subRun = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(sub, 'playthrough', 'subpath.playthrough'),
    'subpath.playthrough',
  );
  const subParity = assertPreviewSmokePlainObject(
    readPreviewSmokeProp(sub, 'parityVsRootPreview', 'subpath.parityVsRootPreview'),
    'subpath.parityVsRootPreview',
  );
  const rawSubParityPassed = readPreviewSmokeProp(
    subParity,
    'passed',
    'subpath.parityVsRootPreview.passed',
  );
  if (typeof rawSubParityPassed !== 'boolean') {
    throw new Error(
      `Invalid preview smoke report.subpath.parityVsRootPreview.passed "${formatUntrustedValue(rawSubParityPassed)}" (expected boolean).`,
    );
  }
  const subParityDiffs = assertPreviewSmokeDenseArray(
    readPreviewSmokeProp(subParity, 'diffs', 'subpath.parityVsRootPreview.diffs'),
    'subpath.parityVsRootPreview.diffs',
  ).map((d) => formatUntrustedValue(d));

  const rawArchive = readPreviewSmokeProp(rawReport, 'archive', 'archive');
  const archiveObj =
    rawArchive !== undefined && rawArchive !== null
      ? assertPreviewSmokePlainObject(rawArchive, 'archive')
      : null;

  const rawDevParitySkipped = readPreviewSmokeProp(
    rawReport,
    'devParitySkipped',
    'devParitySkipped',
  );
  if (typeof rawDevParitySkipped !== 'boolean') {
    throw new Error(
      `Invalid preview smoke report.devParitySkipped "${formatUntrustedValue(rawDevParitySkipped)}" (expected boolean).`,
    );
  }
  const devParitySkipped = rawDevParitySkipped;
  const rawDevParity = readPreviewSmokeProp(rawReport, 'devParity', 'devParity');
  let devSnap: {
    readonly url: string;
    readonly ok: boolean;
    readonly outcome: string;
    readonly hash: string;
    readonly domDigest: string;
    readonly vsRootPassed: boolean;
    readonly vsSubpathPassed: boolean;
    readonly destroyPassed: boolean;
    readonly mounted: string;
    readonly preNonBlank: string;
    readonly postShell: string;
    readonly postCanvas: string;
    readonly postRootChildren: string;
    readonly destroyErrorCount: number;
  } | null = null;
  if (!devParitySkipped && rawDevParity !== null && rawDevParity !== undefined) {
    const dev = assertPreviewSmokePlainObject(rawDevParity, 'devParity');
    const rawDevOk = readPreviewSmokeProp(dev, 'ok', 'devParity.ok');
    if (typeof rawDevOk !== 'boolean') {
      throw new Error(
        `Invalid preview smoke report.devParity.ok "${formatUntrustedValue(rawDevOk)}" (expected boolean).`,
      );
    }
    const devRun = assertPreviewSmokePlainObject(
      readPreviewSmokeProp(dev, 'playthrough', 'devParity.playthrough'),
      'devParity.playthrough',
    );
    const devVsRoot = assertPreviewSmokePlainObject(
      readPreviewSmokeProp(dev, 'parityVsRootPreview', 'devParity.parityVsRootPreview'),
      'devParity.parityVsRootPreview',
    );
    const rawDevVsRootPassed = readPreviewSmokeProp(
      devVsRoot,
      'passed',
      'devParity.parityVsRootPreview.passed',
    );
    if (typeof rawDevVsRootPassed !== 'boolean') {
      throw new Error(
        `Invalid preview smoke report.devParity.parityVsRootPreview.passed "${formatUntrustedValue(rawDevVsRootPassed)}" (expected boolean).`,
      );
    }
    const devVsSub = assertPreviewSmokePlainObject(
      readPreviewSmokeProp(dev, 'parityVsSubpath', 'devParity.parityVsSubpath'),
      'devParity.parityVsSubpath',
    );
    const rawDevVsSubPassed = readPreviewSmokeProp(
      devVsSub,
      'passed',
      'devParity.parityVsSubpath.passed',
    );
    if (typeof rawDevVsSubPassed !== 'boolean') {
      throw new Error(
        `Invalid preview smoke report.devParity.parityVsSubpath.passed "${formatUntrustedValue(rawDevVsSubPassed)}" (expected boolean).`,
      );
    }
    const devDestroy = assertPreviewSmokePlainObject(
      readPreviewSmokeProp(dev, 'destroyLifecycle', 'devParity.destroyLifecycle'),
      'devParity.destroyLifecycle',
    );
    const rawDevDestroyPassed = readPreviewSmokeProp(
      devDestroy,
      'passed',
      'devParity.destroyLifecycle.passed',
    );
    if (typeof rawDevDestroyPassed !== 'boolean') {
      throw new Error(
        `Invalid preview smoke report.devParity.destroyLifecycle.passed "${formatUntrustedValue(rawDevDestroyPassed)}" (expected boolean).`,
      );
    }
    const devDestroyErrors = assertPreviewSmokeDenseArray(
      readPreviewSmokeProp(devDestroy, 'errors', 'devParity.destroyLifecycle.errors'),
      'devParity.destroyLifecycle.errors',
    );
    devSnap = {
      url: formatUntrustedValue(readPreviewSmokeProp(dev, 'url', 'devParity.url')),
      ok: rawDevOk,
      outcome: formatUntrustedValue(
        readPreviewSmokeProp(devRun, 'outcome', 'devParity.playthrough.outcome'),
      ),
      hash: formatUntrustedValue(
        readPreviewSmokeProp(devRun, 'finalStateHash', 'devParity.playthrough.finalStateHash'),
      ),
      domDigest: formatUntrustedValue(
        readPreviewSmokeProp(devRun, 'browserDomDigest', 'devParity.playthrough.browserDomDigest'),
      ),
      vsRootPassed: rawDevVsRootPassed,
      vsSubpathPassed: rawDevVsSubPassed,
      destroyPassed: rawDevDestroyPassed,
      mounted: formatUntrustedValue(
        readPreviewSmokeProp(devDestroy, 'mounted', 'devParity.destroyLifecycle.mounted'),
      ),
      preNonBlank: formatUntrustedValue(
        readPreviewSmokeProp(
          devDestroy,
          'canvasNonBlankBeforeDestroy',
          'devParity.destroyLifecycle.canvasNonBlankBeforeDestroy',
        ),
      ),
      postShell: formatUntrustedValue(
        readPreviewSmokeProp(
          devDestroy,
          'stageShellPresentAfterDestroy',
          'devParity.destroyLifecycle.stageShellPresentAfterDestroy',
        ),
      ),
      postCanvas: formatUntrustedValue(
        readPreviewSmokeProp(
          devDestroy,
          'canvasCountAfterDestroy',
          'devParity.destroyLifecycle.canvasCountAfterDestroy',
        ),
      ),
      postRootChildren: formatUntrustedValue(
        readPreviewSmokeProp(
          devDestroy,
          'testRootChildCountAfterDestroy',
          'devParity.destroyLifecycle.testRootChildCountAfterDestroy',
        ),
      ),
      destroyErrorCount: devDestroyErrors.length,
    };
  }

  const failureReasonsSnap = assertPreviewSmokeDenseArray(
    readPreviewSmokeProp(rawReport, 'failureReasons', 'failureReasons'),
    'failureReasons',
  ).map((r) => formatUntrustedValue(r));

  const lines: string[] = [];
  const rawMeasuredHz = readPreviewSmokeProp(env, 'measuredHz', 'environment.measuredHz');
  lines.push(
    `Nightcodex Preview Smoke — ${rawOk ? 'PASS' : 'FAIL'} (${formatUntrustedValue(readPreviewSmokeProp(rawReport, 'wallDurationMs', 'wallDurationMs'))}ms) | Chrome=${formatUntrustedValue(readPreviewSmokeProp(env, 'chromeVersion', 'environment.chromeVersion'))} | git=${formatUntrustedValue(readPreviewSmokeProp(env, 'gitSha', 'environment.gitSha'))} | renderer=${formatUntrustedValue(readPreviewSmokeProp(env, 'rendererMode', 'environment.rendererMode'))}${rawMeasuredHz !== undefined && rawMeasuredHz !== null ? ` (${formatUntrustedValue(rawMeasuredHz)}Hz)` : ''}`,
  );
  lines.push(
    `Config: port=${formatUntrustedValue(readPreviewSmokeProp(optionsObj, 'port', 'options.port'))} seed=${formatUntrustedValue(readPreviewSmokeProp(optionsObj, 'seed', 'options.seed'))} floors=${formatUntrustedValue(readPreviewSmokeProp(optionsObj, 'floors', 'options.floors'))} subpath=${formatUntrustedValue(readPreviewSmokeProp(optionsObj, 'subpath', 'options.subpath'))} skipDevParity=${formatUntrustedValue(readPreviewSmokeProp(optionsObj, 'skipDevParity', 'options.skipDevParity'))}`,
  );
  if (archiveObj !== null) {
    const archAgg = readPreviewSmokeProp(archiveObj, 'aggregateSha256', 'archive.aggregateSha256');
    lines.push(
      `Archive: ${formatUntrustedValue(readPreviewSmokeProp(archiveObj, 'archivePath', 'archive.archivePath'))} (files=${formatUntrustedValue(readPreviewSmokeProp(archiveObj, 'fileCount', 'archive.fileCount'))}, sha256=${formatUntrustedValue(readPreviewSmokeProp(archiveObj, 'archiveSha256', 'archive.archiveSha256'))}${archAgg !== null && archAgg !== undefined ? `, buildSha256=${formatUntrustedValue(archAgg)}` : ''})`,
    );
    lines.push(
      `Checksum: ${formatUntrustedValue(readPreviewSmokeProp(archiveObj, 'sha256FilePath', 'archive.sha256FilePath'))}`,
    );
  }
  lines.push('');

  lines.push(
    `[Step 1] Root vite preview (${formatUntrustedValue(readPreviewSmokeProp(rootPreview, 'url', 'rootPreview.url'))}): ${rawRootPreviewOk ? 'PASS' : 'FAIL'}`,
  );
  lines.push(
    `  smoke: canvas=${formatUntrustedValue(readPreviewSmokeProp(smoke, 'canvasWidth', 'rootPreview.smoke.canvasWidth'))}x${formatUntrustedValue(readPreviewSmokeProp(smoke, 'canvasHeight', 'rootPreview.smoke.canvasHeight'))} nonBlank=${formatUntrustedValue(readPreviewSmokeProp(smoke, 'canvasNonBlank', 'rootPreview.smoke.canvasNonBlank'))} chunks=${formatUntrustedValue(readPreviewSmokeProp(smoke, 'emittedChunkCount', 'rootPreview.smoke.emittedChunkCount'))} (js=${formatUntrustedValue(readPreviewSmokeProp(smoke, 'jsChunkCount', 'rootPreview.smoke.jsChunkCount'))}, css=${formatUntrustedValue(readPreviewSmokeProp(smoke, 'cssChunkCount', 'rootPreview.smoke.cssChunkCount'))}) httpErrors=${smokeHttpErrors.length} loadFail=${smokeLoadFailures.length} resize=${smokeResizePassed}/${smokeResizeRaw.length} pagehideSave=${rawPagehidePassed ? 'OK' : 'FAIL'} unloadErrors=${formatUntrustedValue(readPreviewSmokeProp(smoke, 'unloadErrorCount', 'rootPreview.smoke.unloadErrorCount'))}`,
  );
  lines.push(
    `  playthrough: outcome=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'outcome', 'rootPreview.playthrough.outcome'))} floor=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'floorReached', 'rootPreview.playthrough.floorReached'))}/${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'floors', 'rootPreview.playthrough.floors'))} (final=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'finalFloor', 'rootPreview.playthrough.finalFloor'))}) steps=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'stepsTaken', 'rootPreview.playthrough.stepsTaken'))} battlesWon=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'battlesWon', 'rootPreview.playthrough.battlesWon'))} pacts=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'pactsSucceeded', 'rootPreview.playthrough.pactsSucceeded'))} relics=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'relicsCollected', 'rootPreview.playthrough.relicsCollected'))} chunks=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'emittedChunkCount', 'rootPreview.playthrough.emittedChunkCount'))} hash=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'finalStateHash', 'rootPreview.playthrough.finalStateHash'))} domDigest=${formatUntrustedValue(readPreviewSmokeProp(rootRun, 'browserDomDigest', 'rootPreview.playthrough.browserDomDigest'))} rAF=${formatUntrustedValue(readPreviewSmokeProp(rootFramePacing, 'effectiveHz', 'rootPreview.playthrough.framePacing.effectiveHz'))}Hz(max=${formatUntrustedValue(readPreviewSmokeProp(rootFramePacing, 'maxFrameMs', 'rootPreview.playthrough.framePacing.maxFrameMs'))}ms,lt=${formatUntrustedValue(readPreviewSmokeProp(rootLongTasks, 'gameplayCount', 'rootPreview.playthrough.longTasks.gameplayCount'))})`,
  );
  if (rootPerfNotes.length > 0) {
    lines.push(`  perfNotes: ${rootPerfNotes.join(' | ')}`);
  }
  if (shotsSnap !== null) {
    lines.push(
      `  screenshots: ${shotsSnap.passed ? 'PASS' : 'FAIL'} (${shotsSnap.fileLabels.join(', ')})`,
    );
  }

  lines.push(
    `[Step 2] Subpath (${formatUntrustedValue(readPreviewSmokeProp(sub, 'url', 'subpath.url'))}): ${rawSubOk ? 'PASS' : 'FAIL'}`,
  );
  lines.push(
    `  isolation: rootIndex404=${formatUntrustedValue(readPreviewSmokeProp(sub, 'rootIndex404Verified', 'subpath.rootIndex404Verified'))} rootAsset404=${formatUntrustedValue(readPreviewSmokeProp(sub, 'rootAsset404Verified', 'subpath.rootAsset404Verified'))} canvasNonBlank=${formatUntrustedValue(readPreviewSmokeProp(sub, 'canvasNonBlank', 'subpath.canvasNonBlank'))} chunks=${formatUntrustedValue(readPreviewSmokeProp(subRun, 'emittedChunkCount', 'subpath.playthrough.emittedChunkCount'))}`,
  );
  lines.push(
    `  playthrough: outcome=${formatUntrustedValue(readPreviewSmokeProp(subRun, 'outcome', 'subpath.playthrough.outcome'))} hash=${formatUntrustedValue(readPreviewSmokeProp(subRun, 'finalStateHash', 'subpath.playthrough.finalStateHash'))} domDigest=${formatUntrustedValue(readPreviewSmokeProp(subRun, 'browserDomDigest', 'subpath.playthrough.browserDomDigest'))} parityVsRoot=${rawSubParityPassed ? 'EXACT' : `DIFF(${subParityDiffs.join(', ')})`}`,
  );

  if (devSnap === null) {
    lines.push('[Step 3] Vite dev parity & destroy lifecycle: SKIPPED (--skip-dev-parity)');
  } else {
    lines.push(`[Step 3] Vite dev parity & destroy (${devSnap.url}): ${devSnap.ok ? 'PASS' : 'FAIL'}`);
    lines.push(
      `  playthrough: outcome=${devSnap.outcome} hash=${devSnap.hash} domDigest=${devSnap.domDigest} vsRoot=${devSnap.vsRootPassed ? 'EXACT' : 'DIFF'} vsSubpath=${devSnap.vsSubpathPassed ? 'EXACT' : 'DIFF'}`,
    );
    lines.push(
      `  destroy(): ${devSnap.destroyPassed ? 'PASS' : 'FAIL'} (mounted=${devSnap.mounted}, preNonBlank=${devSnap.preNonBlank}, postShell=${devSnap.postShell}, postCanvas=${devSnap.postCanvas}, postRootChildren=${devSnap.postRootChildren}, errors=${devSnap.destroyErrorCount})`,
    );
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

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined) {
    return false;
  }
  return pathsEqual(safeRealpath(entryArg), safeRealpath(THIS_FILE));
}

async function runCli(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_PREVIEW_SMOKE_FLAGS);
  const cliAbortController = new AbortController();
  let receivedSignal: NodeJS.Signals | null = null;
  const onSigInt = (): void => {
    receivedSignal = 'SIGINT';
    cliAbortController.abort();
  };
  const onSigTerm = (): void => {
    receivedSignal = 'SIGTERM';
    cliAbortController.abort();
  };
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  try {
    const options = parsePreviewSmokeArgs(rawArgs, REPO_ROOT);
    if (options.help) {
      process.stdout.write(`${formatPreviewSmokeUsage()}\n`);
      return;
    }

    const report = await runPreviewSmoke({
      ...options,
      signal: cliAbortController.signal,
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatPreviewSmokeHumanReport(report)}\n`);
    }

    if (receivedSignal === 'SIGTERM') {
      process.exitCode = 143;
    } else if (receivedSignal === 'SIGINT') {
      process.exitCode = 130;
    } else if (!report.ok) {
      process.exitCode = 1;
    }
  } catch (err: unknown) {
    const message = formatSafeUnknownError(err);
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
