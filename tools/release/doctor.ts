import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { types as utilTypes } from 'node:util';
import {
  REPO_ROOT as BUILD_REPO_ROOT,
  assertOptionalAbortSignal,
  createMarkdownHostPathRedactor,
  findForbiddenSymlinkAncestor,
  formatFiniteFixedNoNegZero,
  formatUnknownError,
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

const THIS_FILE = fileURLToPath(import.meta.url);
export const REPO_ROOT = BUILD_REPO_ROOT;

export const DEFAULT_DOCTOR_SMOKE_PORT = 16780;
export const MAX_DOCTOR_PACKAGE_JSON_BYTES = 1 * 1024 * 1024; // 1 MiB
export const MAX_DOCTOR_PACKAGE_LOCK_BYTES = 16 * 1024 * 1024; // 16 MiB
export const DEFAULT_DOCTOR_GIT_TIMEOUT_MS = 5_000;
const MAX_DOCTOR_GIT_OUTPUT_BYTES = 64 * 1024; // 64 KiB
const DEFAULT_PORT_PROBE_TIMEOUT_MS = 3_000;
const DEFAULT_WINDOWS_CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DEFAULT_MACOS_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEFAULT_LINUX_CHROME_PATH = '/usr/bin/google-chrome';

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const EXACT_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const MD_CONTROL_AND_BIDI_RE =
  /[\x00-\x1f\x7f\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const VALUE_TAKING_DOCTOR_FLAGS: ReadonlySet<string> = new Set([
  '--smoke-port',
  '--chrome-path',
  '--format',
]);

export type DoctorCheckId =
  | 'node-runtime'
  | 'manifest-lock-sync'
  | 'installed-toolchain'
  | 'host-env'
  | 'git-worktree'
  | 'smoke-readiness';

export type DoctorCheckStatus = 'passed' | 'warned' | 'failed' | 'skipped';
export type DoctorOutputFormat = 'text' | 'markdown';

export interface DoctorCliOptions {
  readonly requireCleanGit: boolean;
  readonly checkSmoke: boolean;
  readonly smokePort: number;
  readonly chromePath: string | null;
  readonly format: DoctorOutputFormat;
  readonly json: boolean;
  readonly help: boolean;
}

export interface DoctorCheckResult {
  readonly id: DoctorCheckId;
  readonly label: string;
  readonly status: DoctorCheckStatus;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly details: readonly string[];
  readonly remediation: readonly string[];
}

export interface DoctorPortProbeResult {
  readonly free: boolean;
  readonly error?: string;
}

export interface DoctorGitStatusResult {
  readonly ok: boolean;
  readonly branch: string | null;
  readonly dirtyLines: readonly string[];
  readonly error?: string;
}

export interface RunReleaseDoctorOptions {
  readonly repoRoot?: string;
  readonly cwd?: string;
  readonly requireCleanGit?: boolean;
  readonly checkSmoke?: boolean;
  readonly smokePort?: number;
  readonly chromePath?: string | null;
  readonly signal?: AbortSignal;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nodeVersion?: string;
  readonly allowedNodeFlags?: ReadonlySet<string>;
  readonly gitTimeoutMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly checkPortFree?: (
    port: number,
    signal?: AbortSignal,
  ) => Promise<DoctorPortProbeResult>;
  readonly runGitStatus?: (
    repoRoot: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ) => Promise<DoctorGitStatusResult>;
}

export interface ReleaseDoctorReport {
  readonly ok: boolean;
  readonly repoRoot: string;
  readonly nodeVersion: string;
  readonly platform: NodeJS.Platform;
  readonly requireCleanGit: boolean;
  readonly checkSmoke: boolean;
  readonly smokePort: number | null;
  readonly chromePath: string | null;
  readonly wallDurationMs: number;
  readonly passedCount: number;
  readonly warnedCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly checks: readonly DoctorCheckResult[];
  readonly failureReasons: readonly string[];
  readonly warnings: readonly string[];
}

export interface FormatDoctorMarkdownOptions {
  readonly includePaths?: boolean;
}

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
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

function isSameOrSubpath(parentDir: string, candidatePath: string): boolean {
  const normParent = normalizePathForCompare(parentDir);
  const normCandidate = normalizePathForCompare(candidatePath);
  if (normCandidate === normParent) {
    return true;
  }
  const prefix = normParent.endsWith(path.sep) ? normParent : `${normParent}${path.sep}`;
  return normCandidate.startsWith(prefix);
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

function assertSafeDoctorPath(raw: string, displayLabel: string, flag: string): void {
  const segErr = validateWindowsPathSegments(raw, displayLabel, flag);
  if (segErr !== null) {
    throw new Error(segErr);
  }
}

function resolveSafeDoctorRepoRoot(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawRepoRoot)
  ) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertSafeDoctorPath(rawRepoRoot, rawRepoRoot, 'repoRoot');
  const resolved = path.resolve(rawRepoRoot);
  assertSafeDoctorPath(resolved, rawRepoRoot, 'repoRoot');
  if (pathsEqual(path.parse(resolved).root, resolved)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

function parseStrictSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    return null;
  }
  const match =
    /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      trimmed,
    );
  if (match === null) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch) ||
    major < 0 ||
    minor < 0 ||
    patch < 0
  ) {
    return null;
  }
  return { major, minor, patch, prerelease: match[4] ?? null };
}

function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  return a.patch - b.patch;
}

function satisfiesSingleComparator(version: ParsedSemver, comparator: string): boolean | null {
  const match = /^(\^|~|>=|<=|>|<|=)?v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(comparator);
  if (match === null) {
    return null;
  }
  const op = match[1] ?? '=';
  const target: ParsedSemver = {
    major: Number(match[2]),
    minor: Number(match[3]),
    patch: Number(match[4]),
    prerelease: null,
  };
  if (
    !Number.isSafeInteger(target.major) ||
    !Number.isSafeInteger(target.minor) ||
    !Number.isSafeInteger(target.patch)
  ) {
    return null;
  }
  const cmp = compareSemver(version, target);
  if (op === '=') {
    return cmp === 0;
  }
  if (op === '>=') {
    return cmp >= 0;
  }
  if (op === '>') {
    return cmp > 0;
  }
  if (op === '<=') {
    return cmp <= 0;
  }
  if (op === '<') {
    return cmp < 0;
  }
  if (op === '~') {
    if (target.minor >= Number.MAX_SAFE_INTEGER) {
      return null;
    }
    return (
      cmp >= 0 &&
      compareSemver(version, {
        major: target.major,
        minor: target.minor + 1,
        patch: 0,
        prerelease: null,
      }) < 0
    );
  }
  if (op === '^') {
    if (cmp < 0) {
      return false;
    }
    if (target.major > 0) {
      if (target.major >= Number.MAX_SAFE_INTEGER) {
        return null;
      }
      return (
        compareSemver(version, {
          major: target.major + 1,
          minor: 0,
          patch: 0,
          prerelease: null,
        }) < 0
      );
    }
    if (target.minor > 0) {
      if (target.minor >= Number.MAX_SAFE_INTEGER) {
        return null;
      }
      return (
        compareSemver(version, {
          major: 0,
          minor: target.minor + 1,
          patch: 0,
          prerelease: null,
        }) < 0
      );
    }
    if (target.patch >= Number.MAX_SAFE_INTEGER) {
      return null;
    }
    return (
      compareSemver(version, {
        major: 0,
        minor: 0,
        patch: target.patch + 1,
        prerelease: null,
      }) < 0
    );
  }
  return null;
}

export function satisfiesNodeEngineRange(nodeVersion: string, engineRange: string): boolean {
  if (typeof nodeVersion !== 'string' || typeof engineRange !== 'string') {
    return false;
  }
  const parsed = parseStrictSemver(nodeVersion);
  if (parsed === null || parsed.prerelease !== null) {
    return false;
  }
  const trimmedRange = engineRange.trim();
  if (trimmedRange.length === 0 || trimmedRange.length > 512) {
    return false;
  }
  const rawBranches = trimmedRange.split('||');
  if (rawBranches.length === 0 || rawBranches.length > 32) {
    return false;
  }

  let matchedAnyBranch = false;
  for (const rawBranch of rawBranches) {
    const branch = rawBranch.trim();
    if (branch.length === 0) {
      return false;
    }
    const clauses = branch.split(/\s+/);
    if (clauses.length === 0 || clauses.length > 16) {
      return false;
    }
    let branchOk = true;
    for (const clause of clauses) {
      const res = satisfiesSingleComparator(parsed, clause);
      if (res === null) {
        return false;
      }
      if (!res) {
        branchOk = false;
      }
    }
    if (branchOk) {
      matchedAnyBranch = true;
    }
  }
  return matchedAnyBranch;
}

function parseStrictPortArg(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid --smoke-port="${raw}" (expected integer in [1024, 65535]).`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1024 || parsed > 65535) {
    throw new Error(`Invalid --smoke-port="${raw}" (expected integer in [1024, 65535]).`);
  }
  return parsed;
}

function parseFormatArg(raw: string): DoctorOutputFormat {
  const trimmed = raw.trim();
  if (trimmed === 'text' || trimmed === 'markdown') {
    return trimmed;
  }
  throw new Error(`Invalid --format="${raw}" (expected "text" or "markdown").`);
}

function resolveSafeCliCwd(rawCwd: unknown): string {
  if (
    typeof rawCwd !== 'string' ||
    rawCwd.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawCwd)
  ) {
    throw new Error(
      `Invalid cwd "${formatUntrustedValue(rawCwd)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertSafeDoctorPath(rawCwd, rawCwd, 'cwd');
  const resolved = path.resolve(rawCwd);
  assertSafeDoctorPath(resolved, rawCwd, 'cwd');
  return resolved;
}

function validateChromePathValue(raw: string, baseDir: string, flag: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    raw.trimStart().startsWith('-') ||
    CONTROL_CHARS_RE.test(raw) ||
    raw.endsWith('/') ||
    raw.endsWith('\\') ||
    /(?:^|[/\\])\.\.?$/.test(trimmed)
  ) {
    throw new Error(`Option ${flag} requires a non-empty valid file path.`);
  }
  assertSafeDoctorPath(raw, raw, flag);
  const resolved = path.resolve(baseDir, raw);
  assertSafeDoctorPath(resolved, raw, flag);
  return resolved;
}

export function parseDoctorCliArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
): DoctorCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedCwd = resolveSafeCliCwd(cwd);

  let requireCleanGit = false;
  let sawRequireCleanGit = false;
  let checkSmoke = false;
  let sawCheckSmoke = false;
  let smokePort = DEFAULT_DOCTOR_SMOKE_PORT;
  let sawSmokePort = false;
  let chromePath: string | null = null;
  let sawChromePath = false;
  let format: DoctorOutputFormat = 'text';
  let sawFormat = false;
  let json = false;
  let sawJson = false;
  let help = false;

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--require-clean-git') {
      if (sawRequireCleanGit) {
        throw new Error('Duplicate --require-clean-git option.');
      }
      requireCleanGit = true;
      sawRequireCleanGit = true;
    } else if (arg === '--check-smoke') {
      if (sawCheckSmoke) {
        throw new Error('Duplicate --check-smoke option.');
      }
      checkSmoke = true;
      sawCheckSmoke = true;
    } else if (arg === '--smoke-port') {
      if (sawSmokePort) {
        throw new Error('Duplicate --smoke-port option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined || next.trim().length === 0) {
        throw new Error('Option --smoke-port requires an integer in [1024, 65535].');
      }
      smokePort = parseStrictPortArg(next);
      sawSmokePort = true;
      i += 1;
    } else if (arg.startsWith('--smoke-port=')) {
      if (sawSmokePort) {
        throw new Error('Duplicate --smoke-port option.');
      }
      smokePort = parseStrictPortArg(arg.slice('--smoke-port='.length));
      sawSmokePort = true;
    } else if (arg === '--chrome-path') {
      if (sawChromePath) {
        throw new Error('Duplicate --chrome-path option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined) {
        throw new Error('Option --chrome-path requires a non-empty valid path.');
      }
      chromePath = validateChromePathValue(next, resolvedCwd, '--chrome-path');
      sawChromePath = true;
      i += 1;
    } else if (arg.startsWith('--chrome-path=')) {
      if (sawChromePath) {
        throw new Error('Duplicate --chrome-path option.');
      }
      chromePath = validateChromePathValue(
        arg.slice('--chrome-path='.length),
        resolvedCwd,
        '--chrome-path',
      );
      sawChromePath = true;
    } else if (arg === '--format') {
      if (sawFormat) {
        throw new Error('Duplicate --format option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined || next.trim().length === 0) {
        throw new Error('Option --format requires "text" or "markdown".');
      }
      format = parseFormatArg(next);
      sawFormat = true;
      i += 1;
    } else if (arg.startsWith('--format=')) {
      if (sawFormat) {
        throw new Error('Duplicate --format option.');
      }
      format = parseFormatArg(arg.slice('--format='.length));
      sawFormat = true;
    } else if (arg === '--json') {
      if (sawJson) {
        throw new Error('Duplicate --json option.');
      }
      json = true;
      sawJson = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (sawFormat && sawJson) {
    throw new Error('Options --format and --json are mutually exclusive.');
  }
  if (!checkSmoke) {
    if (sawSmokePort) {
      throw new Error('Option --smoke-port requires --check-smoke.');
    }
    if (sawChromePath) {
      throw new Error('Option --chrome-path requires --check-smoke.');
    }
  }

  return {
    requireCleanGit,
    checkSmoke,
    smokePort,
    chromePath,
    format,
    json,
    help,
  };
}

function readJsonStrictBounded(
  filePath: string,
  maxBytes: number,
  label: string,
): { readonly ok: true; readonly value: Readonly<Record<string, unknown>> } | { readonly ok: false; readonly error: string } {
  const ancestor = findForbiddenSymlinkAncestor(filePath);
  if (ancestor.kind === 'symlink') {
    return {
      ok: false,
      error: `${label} traverses forbidden symbolic link/junction ancestor "${ancestor.ancestor}".`,
    };
  }
  if (ancestor.kind === 'error') {
    return {
      ok: false,
      error: `${label} failed ancestor inspection at "${ancestor.ancestor}": ${ancestor.message}`,
    };
  }

  const readRes = readRegularFileSafeBounded({
    filePath,
    maxBytes,
    minBytes: 1,
    label,
  });
  if (!readRes.ok) {
    return { ok: false, error: readRes.error };
  }

  let text: string;
  try {
    text = STRICT_UTF8_DECODER.decode(readRes.buffer);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `${label} is not valid UTF-8: ${formatUnknownError(err)}`,
    };
  }
  if (text.startsWith('\uFEFF')) {
    return {
      ok: false,
      error: `${label} must not start with a UTF-8 BOM (invalid RFC 8259 JSON).`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `${label} failed JSON parsing: ${formatUnknownError(err)}`,
    };
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      error: `${label} root must be a JSON object.`,
    };
  }
  return { ok: true, value: parsed };
}

function hasOwn(obj: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function stringMapsEqual(
  a: unknown,
  b: unknown,
  label: string,
): readonly string[] {
  const diffs: string[] = [];
  if (!isPlainObject(a) || !isPlainObject(b)) {
    diffs.push(`${label} is missing or not a plain object in package.json / package-lock.json.`);
    return diffs;
  }
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  const allKeys = Array.from(new Set([...aKeys, ...bKeys])).sort();
  for (const key of allKeys) {
    const aVal = hasOwn(a, key) ? a[key] : undefined;
    const bVal = hasOwn(b, key) ? b[key] : undefined;
    if (typeof aVal !== 'string' || typeof bVal !== 'string' || aVal !== bVal) {
      diffs.push(
        `${label}.${key} mismatch: package.json=${formatUntrustedValue(aVal)} vs package-lock.json=${formatUntrustedValue(bVal)}.`,
      );
    }
  }
  return diffs;
}

function checkRegularNonEmptyFile(
  filePath: string,
  label: string,
): { readonly ok: true; readonly bytes: number } | { readonly ok: false; readonly error: string } {
  const ancestor = findForbiddenSymlinkAncestor(filePath);
  if (ancestor.kind === 'symlink') {
    return {
      ok: false,
      error: `${label} traverses forbidden symbolic link/junction ancestor "${ancestor.ancestor}".`,
    };
  }
  if (ancestor.kind === 'error') {
    return {
      ok: false,
      error: `${label} failed ancestor inspection at "${ancestor.ancestor}": ${ancestor.message}`,
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch (err: unknown) {
    return {
      ok: false,
      error: `${label} is missing or unreadable (${formatUnknownError(err)}).`,
    };
  }
  if (stat.isSymbolicLink()) {
    return {
      ok: false,
      error: `${label} must be a regular file, not a symbolic link.`,
    };
  }
  if (!stat.isFile()) {
    return {
      ok: false,
      error: `${label} must be a regular file.`,
    };
  }
  if (stat.size <= 0) {
    return {
      ok: false,
      error: `${label} is empty (0 bytes).`,
    };
  }
  return { ok: true, bytes: stat.size };
}

function checkChromeExecutableFile(
  filePath: string,
  label: string,
  platform: NodeJS.Platform,
  repoRoot: string,
): { readonly ok: true; readonly bytes: number } | { readonly ok: false; readonly error: string } {
  // On Windows or paths inside repoRoot (lexically or canonically), strictly forbid symlink/junction ancestors and leaf symlinks.
  // On POSIX external OS/package-manager paths (e.g., /bin -> usr/bin, Homebrew, Nix, /opt/chrome-current),
  // follow standard OS/package-manager symlinks consistently with tools/playtest/cdp.ts.
  const canonicalRepoRoot = safeRealpath(repoRoot);
  const canonicalFilePath = safeRealpath(filePath);
  const enforceStrictSymlinkGuard =
    platform === 'win32' ||
    isSameOrSubpath(repoRoot, filePath) ||
    isSameOrSubpath(canonicalRepoRoot, filePath) ||
    isSameOrSubpath(canonicalRepoRoot, canonicalFilePath);
  if (enforceStrictSymlinkGuard) {
    const ancestor = findForbiddenSymlinkAncestor(filePath);
    if (ancestor.kind === 'symlink') {
      return {
        ok: false,
        error: `${label} traverses forbidden symbolic link/junction ancestor "${ancestor.ancestor}".`,
      };
    }
    if (ancestor.kind === 'error') {
      return {
        ok: false,
        error: `${label} failed ancestor inspection at "${ancestor.ancestor}": ${ancestor.message}`,
      };
    }
  }

  let effectiveStat: fs.Stats;
  if (enforceStrictSymlinkGuard) {
    let lstat: fs.Stats;
    try {
      lstat = fs.lstatSync(filePath);
    } catch (err: unknown) {
      return {
        ok: false,
        error: `${label} is missing or unreadable (${formatUnknownError(err)}).`,
      };
    }
    if (lstat.isSymbolicLink()) {
      return {
        ok: false,
        error: `${label} must be a regular file, not a symbolic link.`,
      };
    }
    effectiveStat = lstat;
  } else {
    try {
      effectiveStat = fs.statSync(filePath);
    } catch (err: unknown) {
      return {
        ok: false,
        error: `${label} is missing or unreadable (${formatUnknownError(err)}).`,
      };
    }
  }
  if (!effectiveStat.isFile()) {
    return {
      ok: false,
      error: `${label} must resolve to a regular file.`,
    };
  }
  if (effectiveStat.size <= 0) {
    return {
      ok: false,
      error: `${label} is empty (0 bytes).`,
    };
  }
  return { ok: true, bytes: effectiveStat.size };
}

async function defaultProbeLoopbackPortFree(
  port: number,
  signal?: AbortSignal,
): Promise<DoctorPortProbeResult> {
  if (signal?.aborted) {
    throw new Error('Release doctor aborted by signal.');
  }
  return new Promise<DoctorPortProbeResult>((resolve, reject) => {
    const server = net.createServer();
    let connectSock: net.Socket | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanupSock = (): void => {
      if (connectSock !== null) {
        const sock = connectSock;
        connectSock = null;
        sock.removeAllListeners();
        // Keep a no-op error listener so teardown errors after destroy() never become uncaught.
        sock.on('error', () => {});
        sock.destroy();
      }
    };

    const cleanupListeners = (): void => {
      cleanupSock();
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal !== undefined) {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch {
          // Best-effort abort listener cleanup.
        }
      }
    };

    const finish = (res: DoctorPortProbeResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupListeners();
      resolve(res);
    };

    const failAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupListeners();
      try {
        server.close();
      } catch {
        // Ignore close errors during abort.
      }
      reject(new Error('Release doctor aborted by signal.'));
    };

    const onAbort = (): void => {
      failAbort();
    };

    if (signal !== undefined) {
      try {
        signal.addEventListener('abort', onAbort, { once: true });
      } catch (err: unknown) {
        settled = true;
        reject(new Error(`Invalid signal listener registration: ${formatUnknownError(err)}`));
        return;
      }
      if (signal.aborted) {
        failAbort();
        return;
      }
    }

    timer = setTimeout(() => {
      try {
        server.close();
      } catch {
        // Ignore close errors on timeout.
      }
      finish({ free: false, error: `Loopback bind probe timed out after ${DEFAULT_PORT_PROBE_TIMEOUT_MS} ms.` });
    }, DEFAULT_PORT_PROBE_TIMEOUT_MS);
    timer.unref();

    server.on('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? 'ERR';
      const detail =
        code === 'EADDRINUSE'
          ? `Port 127.0.0.1:${port} is already in use (${code}).`
          : `Failed binding 127.0.0.1:${port} (${code}: ${formatUnknownError(err)}).`;
      finish({ free: false, error: detail });
    });

    server.once('listening', () => {
      server.close((closeErr) => {
        if (settled) {
          return;
        }
        if (signal?.aborted) {
          failAbort();
          return;
        }
        if (closeErr !== undefined && closeErr !== null) {
          finish({
            free: false,
            error: `Port 127.0.0.1:${port} failed clean close: ${formatUnknownError(closeErr)}`,
          });
          return;
        }
        // Secondary fast loopback connect probe catches wildcard 0.0.0.0 / dual-stack listeners on Windows
        // (mirrors tools/release/preview-smoke.ts & tools/playtest/cdp.ts assertPortAvailable).
        const sock = net.createConnection({ host: '127.0.0.1', port });
        connectSock = sock;
        sock.setTimeout(50);
        sock.once('connect', () => {
          finish({
            free: false,
            error: `Port 127.0.0.1:${port} is already responding (wildcard/dual-stack listener).`,
          });
        });
        sock.once('timeout', () => {
          finish({ free: true });
        });
        sock.once('error', () => {
          finish({ free: true });
        });
      });
    });

    try {
      server.listen({ host: '127.0.0.1', port, exclusive: true });
    } catch (err: unknown) {
      finish({ free: false, error: formatUnknownError(err) });
    }
  });
}

async function defaultRunGitStatus(
  repoRoot: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DoctorGitStatusResult> {
  if (signal?.aborted) {
    throw new Error('Release doctor aborted by signal.');
  }

  return new Promise<DoctorGitStatusResult>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let child: ReturnType<typeof spawn> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;

    const killChild = (): void => {
      if (child === null) {
        return;
      }
      const target = child;
      const pid = target.pid;
      try {
        target.stdout?.destroy();
        target.stderr?.destroy();
      } catch {
        // Ignore stream destruction errors.
      }
      if (pid !== undefined) {
        try {
          if (process.platform === 'win32') {
            const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true,
            });
            killer.unref();
            killer.once('error', () => {
              try {
                target.kill();
              } catch {
                // Best-effort fallback kill.
              }
            });
            killer.once('exit', (kCode) => {
              if (kCode !== 0) {
                try {
                  target.kill();
                } catch {
                  // Best-effort fallback kill.
                }
              }
            });
          } else {
            try {
              process.kill(-pid, 'SIGKILL');
            } catch {
              target.kill('SIGKILL');
            }
          }
        } catch {
          try {
            target.kill();
          } catch {
            // Best-effort process cleanup.
          }
        }
      }
      try {
        target.unref();
      } catch {
        // Best-effort unref.
      }
    };

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal !== undefined) {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch {
          // Best-effort listener cleanup.
        }
      }
    };

    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      killChild();
      reject(new Error('Release doctor aborted by signal.'));
    };

    // Subscribe BEFORE timer & spawn() so throwing addEventListener or abort racing with spawn never leaks.
    if (signal !== undefined) {
      try {
        signal.addEventListener('abort', onAbort, { once: true });
      } catch (err: unknown) {
        settled = true;
        reject(new Error(`Invalid signal listener registration: ${formatUnknownError(err)}`));
        return;
      }
      if (signal.aborted) {
        onAbort();
        return;
      }
    }

    timer = setTimeout(() => {
      timedOut = true;
      killChild();
      if (!settled) {
        settled = true;
        cleanup();
        resolve({
          ok: false,
          branch: null,
          dirtyLines: [],
          error: `git status timed out after ${timeoutMs} ms.`,
        });
      }
    }, timeoutMs);
    timer.unref();

    try {
      child = spawn('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-b'], {
        cwd: repoRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (err: unknown) {
      if (!settled) {
        settled = true;
        cleanup();
        resolve({
          ok: false,
          branch: null,
          dirtyLines: [],
          error: `Failed to spawn git: ${formatUnknownError(err)}`,
        });
      }
      return;
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      const remaining = MAX_DOCTOR_GIT_OUTPUT_BYTES - stdoutBytes;
      if (remaining > 0) {
        const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
        stdoutChunks.push(slice);
        stdoutBytes += slice.length;
      }
      if (chunk.length > remaining) {
        stdoutTruncated = true;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const remaining = MAX_DOCTOR_GIT_OUTPUT_BYTES - stderrBytes;
      if (remaining > 0) {
        const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      }
    });

    child.once('error', (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve({
        ok: false,
        branch: null,
        dirtyLines: [],
        error: `git status error: ${formatUnknownError(err)}`,
      });
    });

    child.once('close', (code: number | null) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (timedOut) {
        return;
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code !== 0) {
        resolve({
          ok: false,
          branch: null,
          dirtyLines: [],
          error: stderr.length > 0 ? `git exited ${String(code)}: ${stderr}` : `git exited ${String(code)}.`,
        });
        return;
      }
      const rawLines = stdout.split(/\r?\n/).filter((line) => line.length > 0);
      let branch: string | null = null;
      const dirtyLines: string[] = [];
      for (let i = 0; i < rawLines.length; i += 1) {
        const line = rawLines[i]!;
        if (i === 0 && line.startsWith('## ')) {
          const branchPart = line.slice(3).trim();
          const dotIdx = branchPart.indexOf('...');
          branch = dotIdx >= 0 ? branchPart.slice(0, dotIdx) : branchPart;
        } else {
          dirtyLines.push(line);
        }
      }
      if (stdoutTruncated) {
        dirtyLines.push('... (git status output truncated at 64 KiB)');
      }
      resolve({ ok: true, branch, dirtyLines });
    });
  });
}

function resolveDefaultChromePathForPlatform(platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return DEFAULT_WINDOWS_CHROME_PATH;
  }
  if (platform === 'darwin') {
    return DEFAULT_MACOS_CHROME_PATH;
  }
  return DEFAULT_LINUX_CHROME_PATH;
}

export async function runReleaseDoctor(
  options: RunReleaseDoctorOptions = {},
): Promise<ReleaseDoctorReport> {
  const wallStart = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid release doctor options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }

  // Snapshot ALL option properties ONCE upfront inside try/catch (prevents flipping-getter downgrade or raw TypeError).
  let rawRepoRoot: unknown;
  let rawCwd: unknown;
  let rawRequireCleanGit: unknown;
  let rawCheckSmoke: unknown;
  let rawSmokePort: unknown;
  let rawChromePath: unknown;
  let rawSignal: unknown;
  let rawEnv: unknown;
  let rawNodeVersion: unknown;
  let rawAllowedNodeFlags: unknown;
  let rawGitTimeoutMs: unknown;
  let rawPlatform: unknown;
  let rawCheckPortFree: unknown;
  let rawRunGitStatus: unknown;
  try {
    rawRepoRoot = options.repoRoot;
    rawCwd = options.cwd;
    rawRequireCleanGit = options.requireCleanGit;
    rawCheckSmoke = options.checkSmoke;
    rawSmokePort = options.smokePort;
    rawChromePath = options.chromePath;
    rawSignal = options.signal;
    rawEnv = options.env;
    rawNodeVersion = options.nodeVersion;
    rawAllowedNodeFlags = options.allowedNodeFlags;
    rawGitTimeoutMs = options.gitTimeoutMs;
    rawPlatform = options.platform;
    rawCheckPortFree = options.checkPortFree;
    rawRunGitStatus = options.runGitStatus;
  } catch (err: unknown) {
    throw new Error(
      `Invalid release doctor options: failed reading option property (${formatUnknownError(err)}).`,
    );
  }

  const validatedSignal = assertOptionalAbortSignal(rawSignal);
  const checkAborted = (): void => {
    if (validatedSignal?.aborted) {
      throw new Error('Release doctor aborted by signal.');
    }
  };
  checkAborted();

  const resolvedRepoRoot =
    rawRepoRoot !== undefined ? resolveSafeDoctorRepoRoot(rawRepoRoot) : REPO_ROOT;

  let effectiveCwd = process.cwd();
  if (rawCwd !== undefined) {
    if (
      typeof rawCwd !== 'string' ||
      rawCwd.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawCwd)
    ) {
      throw new Error(
        `Invalid cwd "${formatUntrustedValue(rawCwd)}" (expected non-empty path without control characters).`,
      );
    }
    assertSafeDoctorPath(rawCwd, rawCwd, 'cwd');
    effectiveCwd = path.resolve(rawCwd);
    assertSafeDoctorPath(effectiveCwd, rawCwd, 'cwd');
  }

  if (rawRequireCleanGit !== undefined && typeof rawRequireCleanGit !== 'boolean') {
    throw new Error(
      `Invalid requireCleanGit "${formatUntrustedValue(rawRequireCleanGit)}" (expected boolean).`,
    );
  }
  const requireCleanGit = rawRequireCleanGit === true;

  if (rawCheckSmoke !== undefined && typeof rawCheckSmoke !== 'boolean') {
    throw new Error(
      `Invalid checkSmoke "${formatUntrustedValue(rawCheckSmoke)}" (expected boolean).`,
    );
  }
  const checkSmoke = rawCheckSmoke === true;

  let smokePort = DEFAULT_DOCTOR_SMOKE_PORT;
  if (rawSmokePort !== undefined) {
    if (
      typeof rawSmokePort !== 'number' ||
      !Number.isSafeInteger(rawSmokePort) ||
      rawSmokePort < 1024 ||
      rawSmokePort > 65535
    ) {
      throw new Error(
        `Invalid smokePort "${formatUntrustedValue(rawSmokePort)}" (expected integer in [1024, 65535]).`,
      );
    }
    smokePort = rawSmokePort;
  }

  let explicitChromePath: string | null = null;
  if (rawChromePath !== undefined && rawChromePath !== null) {
    if (
      typeof rawChromePath !== 'string' ||
      rawChromePath.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawChromePath)
    ) {
      throw new Error(
        `Invalid chromePath "${formatUntrustedValue(rawChromePath)}" (expected non-empty path without control characters).`,
      );
    }
    if (
      rawChromePath.endsWith('/') ||
      rawChromePath.endsWith('\\') ||
      /(?:^|[/\\])\.\.?$/.test(rawChromePath)
    ) {
      throw new Error(
        `Invalid chromePath "${formatUntrustedValue(rawChromePath)}" (must point to a Chrome executable file, not a directory).`,
      );
    }
    assertSafeDoctorPath(rawChromePath, rawChromePath, 'chromePath');
    const resolvedChrome = path.resolve(effectiveCwd, rawChromePath);
    assertSafeDoctorPath(resolvedChrome, rawChromePath, 'chromePath');
    explicitChromePath = resolvedChrome;
  }

  if (
    rawPlatform !== undefined &&
    (typeof rawPlatform !== 'string' ||
      rawPlatform.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawPlatform))
  ) {
    throw new Error(
      `Invalid platform "${formatUntrustedValue(rawPlatform)}" (expected non-empty platform string).`,
    );
  }
  const platform: NodeJS.Platform =
    rawPlatform !== undefined ? (rawPlatform as NodeJS.Platform) : process.platform;

  let envSnapshot: Readonly<Record<string, string | undefined>>;
  if (rawEnv === undefined) {
    envSnapshot = {
      NIGHTCODEX_PREFLIGHT_INNER: process.env['NIGHTCODEX_PREFLIGHT_INNER'],
      npm_config_store_dir: process.env['npm_config_store_dir'],
      NODE_OPTIONS: process.env['NODE_OPTIONS'],
      CHROME_PATH: process.env['CHROME_PATH'],
    };
  } else {
    if (!isPlainObject(rawEnv)) {
      throw new Error(
        `Invalid env option "${formatUntrustedValue(rawEnv)}" (expected plain object).`,
      );
    }
    if (platform === 'win32') {
      const targetEnvKeysLower = new Set([
        'nightcodex_preflight_inner',
        'npm_config_store_dir',
        'node_options',
        'chrome_path',
      ]);
      const exactVals = new Map<string, string>();
      const lowerVals = new Map<string, string>();
      try {
        for (const key of Object.keys(rawEnv)) {
          const lowerKey = key.toLowerCase();
          if (!targetEnvKeysLower.has(lowerKey)) {
            continue;
          }
          const val = rawEnv[key];
          if (typeof val !== 'string') {
            continue;
          }
          exactVals.set(key, val);
          if (!lowerVals.has(lowerKey)) {
            lowerVals.set(lowerKey, val);
          }
        }
      } catch (err: unknown) {
        throw new Error(
          `Invalid env option: failed reading environment property (${formatUnknownError(err)}).`,
        );
      }
      const snapWinEnv = (key: string): string | undefined =>
        exactVals.get(key) ?? lowerVals.get(key.toLowerCase());
      envSnapshot = {
        NIGHTCODEX_PREFLIGHT_INNER: snapWinEnv('NIGHTCODEX_PREFLIGHT_INNER'),
        npm_config_store_dir: snapWinEnv('npm_config_store_dir'),
        NODE_OPTIONS: snapWinEnv('NODE_OPTIONS'),
        CHROME_PATH: snapWinEnv('CHROME_PATH'),
      };
    } else {
      const snapEnv = (key: string): string | undefined => {
        try {
          const val = hasOwn(rawEnv, key) ? rawEnv[key] : undefined;
          return typeof val === 'string' ? val : undefined;
        } catch (err: unknown) {
          throw new Error(
            `Invalid env option: failed reading "${key}" (${formatUnknownError(err)}).`,
          );
        }
      };
      envSnapshot = {
        NIGHTCODEX_PREFLIGHT_INNER: snapEnv('NIGHTCODEX_PREFLIGHT_INNER'),
        npm_config_store_dir: snapEnv('npm_config_store_dir'),
        NODE_OPTIONS: snapEnv('NODE_OPTIONS'),
        CHROME_PATH: snapEnv('CHROME_PATH'),
      };
    }
  }

  if (
    rawNodeVersion !== undefined &&
    (typeof rawNodeVersion !== 'string' ||
      rawNodeVersion.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawNodeVersion))
  ) {
    throw new Error(
      `Invalid nodeVersion "${formatUntrustedValue(rawNodeVersion)}" (expected non-empty version string without control characters).`,
    );
  }
  const nodeVersion = rawNodeVersion !== undefined ? rawNodeVersion.trim() : process.versions.node;

  let allowedNodeFlags: ReadonlySet<string>;
  if (rawAllowedNodeFlags === undefined) {
    allowedNodeFlags = process.allowedNodeEnvironmentFlags;
  } else if (utilTypes.isSet(rawAllowedNodeFlags)) {
    const copy = new Set<string>();
    try {
      for (const flag of rawAllowedNodeFlags) {
        if (typeof flag === 'string') {
          copy.add(flag);
        }
      }
    } catch (err: unknown) {
      throw new Error(
        `Invalid allowedNodeFlags: failed iterating Set (${formatUnknownError(err)}).`,
      );
    }
    allowedNodeFlags = copy;
  } else {
    throw new Error(
      `Invalid allowedNodeFlags "${formatUntrustedValue(rawAllowedNodeFlags)}" (expected Set<string>).`,
    );
  }

  let gitTimeoutMs = DEFAULT_DOCTOR_GIT_TIMEOUT_MS;
  if (rawGitTimeoutMs !== undefined) {
    if (
      typeof rawGitTimeoutMs !== 'number' ||
      !Number.isSafeInteger(rawGitTimeoutMs) ||
      rawGitTimeoutMs < 100 ||
      rawGitTimeoutMs > 60_000
    ) {
      throw new Error(
        `Invalid gitTimeoutMs "${formatUntrustedValue(rawGitTimeoutMs)}" (expected integer in [100, 60000]).`,
      );
    }
    gitTimeoutMs = rawGitTimeoutMs;
  }

  if (rawCheckPortFree !== undefined && typeof rawCheckPortFree !== 'function') {
    throw new Error(
      `Invalid checkPortFree "${formatUntrustedValue(rawCheckPortFree)}" (expected function).`,
    );
  }
  const checkPortFreeFn =
    rawCheckPortFree !== undefined
      ? (rawCheckPortFree as (port: number, signal?: AbortSignal) => Promise<DoctorPortProbeResult>)
      : defaultProbeLoopbackPortFree;

  if (rawRunGitStatus !== undefined && typeof rawRunGitStatus !== 'function') {
    throw new Error(
      `Invalid runGitStatus "${formatUntrustedValue(rawRunGitStatus)}" (expected function).`,
    );
  }
  const runGitStatusFn =
    rawRunGitStatus !== undefined
      ? (rawRunGitStatus as (
          repoRoot: string,
          timeoutMs: number,
          signal?: AbortSignal,
        ) => Promise<DoctorGitStatusResult>)
      : defaultRunGitStatus;

  // Validate repoRoot existence & reject symlinked repoRoot / symlink ancestors upfront.
  const repoAncestor = findForbiddenSymlinkAncestor(resolvedRepoRoot);
  if (repoAncestor.kind === 'symlink') {
    throw new Error(
      `Refusing repoRoot "${resolvedRepoRoot}": traverses forbidden symbolic link/junction ancestor "${repoAncestor.ancestor}".`,
    );
  }
  if (repoAncestor.kind === 'error') {
    throw new Error(
      `Refusing repoRoot "${resolvedRepoRoot}": failed ancestor inspection at "${repoAncestor.ancestor}": ${repoAncestor.message}`,
    );
  }
  let repoStat: fs.Stats;
  try {
    repoStat = fs.lstatSync(resolvedRepoRoot);
  } catch (err: unknown) {
    throw new Error(
      `Refusing repoRoot "${resolvedRepoRoot}": cannot inspect directory (${formatUnknownError(err)}).`,
    );
  }
  if (repoStat.isSymbolicLink() || !repoStat.isDirectory()) {
    throw new Error(
      `Refusing repoRoot "${resolvedRepoRoot}": must be a regular non-symlink directory.`,
    );
  }

  // Pre-load package.json and package-lock.json ONCE so checks 1, 2, 3 share parsed snapshots (zero duplicate I/O).
  const pkgJsonPath = path.join(resolvedRepoRoot, 'package.json');
  const pkgLockPath = path.join(resolvedRepoRoot, 'package-lock.json');
  const pkgJsonRes = readJsonStrictBounded(pkgJsonPath, MAX_DOCTOR_PACKAGE_JSON_BYTES, 'package.json');
  const pkgLockRes = readJsonStrictBounded(pkgLockPath, MAX_DOCTOR_PACKAGE_LOCK_BYTES, 'package-lock.json');

  const checks: DoctorCheckResult[] = [];

  // Check 1: node-runtime
  checkAborted();
  {
    const t0 = performance.now();
    const details: string[] = [];
    const remediation: string[] = [];
    let status: DoctorCheckStatus = 'passed';

    const enginesObj = pkgJsonRes.ok ? pkgJsonRes.value['engines'] : undefined;
    const requiredNodeRange =
      isPlainObject(enginesObj) && typeof enginesObj['node'] === 'string'
        ? enginesObj['node']
        : null;

    const parsedNode = parseStrictSemver(nodeVersion);
    if (parsedNode === null) {
      status = 'failed';
      details.push(`Unable to parse Node.js version "${nodeVersion}".`);
      remediation.push('Run with a supported Node.js release matching package.json#engines.node.');
    } else if (requiredNodeRange === null) {
      status = 'failed';
      details.push('Cannot verify Node.js engine range because package.json#engines.node is missing or unreadable.');
      remediation.push('Ensure package.json declares a valid engines.node constraint.');
    } else if (!satisfiesNodeEngineRange(nodeVersion, requiredNodeRange)) {
      status = 'failed';
      details.push(
        `Node.js v${nodeVersion} does not satisfy package.json#engines.node "${requiredNodeRange}".`,
      );
      remediation.push(`Switch to a supported Node.js version matching "${requiredNodeRange}".`);
    } else {
      details.push(`Node.js v${nodeVersion} satisfies "${requiredNodeRange}".`);
      const expectsWebstorageFlag =
        parsedNode.major > 22 || (parsedNode.major === 22 && parsedNode.minor >= 4);
      if (expectsWebstorageFlag) {
        const hasOptOut =
          allowedNodeFlags.has('--no-experimental-webstorage') ||
          allowedNodeFlags.has('--no-webstorage');
        if (hasOptOut) {
          const activeFlag = allowedNodeFlags.has('--no-experimental-webstorage')
            ? '--no-experimental-webstorage'
            : '--no-webstorage';
          details.push(`WebStorage opt-out flag supported (${activeFlag}).`);
        } else {
          status = 'warned';
          details.push(
            `Node.js v${nodeVersion} does not advertise --no-experimental-webstorage or --no-webstorage in allowedNodeEnvironmentFlags; Vitest workers may emit ExperimentalWarning.`,
          );
          remediation.push('Upgrade to standard Node 22.18+/24+/26+ build with WebStorage opt-out flag support.');
        }
      }
    }

    const summary =
      status === 'passed'
        ? `PASS (Node v${nodeVersion})`
        : status === 'warned'
          ? `WARN (Node v${nodeVersion}, missing webstorage opt-out flag)`
          : `FAIL (Node v${nodeVersion})`;

    checks.push({
      id: 'node-runtime',
      label: 'Node.js runtime & engine compatibility',
      status,
      ok: status !== 'failed',
      durationMs: roundMs(performance.now() - t0),
      summary,
      details,
      remediation,
    });
  }

  // Check 2: manifest-lock-sync
  checkAborted();
  let lockPackagesMap: Readonly<Record<string, unknown>> | null = null;
  {
    const t0 = performance.now();
    const errors: string[] = [];
    const details: string[] = [];
    const remediation: string[] = [];

    if (!pkgJsonRes.ok) {
      errors.push(pkgJsonRes.error);
    }
    if (!pkgLockRes.ok) {
      errors.push(pkgLockRes.error);
    }

    if (pkgJsonRes.ok && pkgLockRes.ok) {
      const pkg = pkgJsonRes.value;
      const lock = pkgLockRes.value;

      const pkgName = typeof pkg['name'] === 'string' ? pkg['name'] : null;
      const pkgVer = typeof pkg['version'] === 'string' ? pkg['version'] : null;
      const lockName = typeof lock['name'] === 'string' ? lock['name'] : null;
      const lockVer = typeof lock['version'] === 'string' ? lock['version'] : null;
      const lockfileVersion = lock['lockfileVersion'];

      if (pkgName === null || pkgName.trim().length === 0) {
        errors.push('package.json#name must be a non-empty string.');
      }
      if (pkgVer === null || !EXACT_SEMVER_RE.test(pkgVer)) {
        errors.push(`package.json#version "${formatUntrustedValue(pkg['version'])}" must be an exact semver (x.y.z).`);
      }
      if (typeof lockfileVersion !== 'number' || !Number.isSafeInteger(lockfileVersion) || lockfileVersion < 2) {
        errors.push(
          `package-lock.json#lockfileVersion "${formatUntrustedValue(lockfileVersion)}" must be an integer >= 2.`,
        );
      }
      if (pkgName !== null && lockName !== pkgName) {
        errors.push(`Root package name mismatch: package.json="${pkgName}" vs package-lock.json="${formatUntrustedValue(lockName)}".`);
      }
      if (pkgVer !== null && lockVer !== pkgVer) {
        errors.push(`Root package version mismatch: package.json="${pkgVer}" vs package-lock.json="${formatUntrustedValue(lockVer)}".`);
      }

      const deps = pkg['dependencies'];
      const phaserSpec = isPlainObject(deps) ? deps['phaser'] : undefined;
      if (typeof phaserSpec !== 'string' || !EXACT_SEMVER_RE.test(phaserSpec)) {
        errors.push(
          `package.json#dependencies.phaser "${formatUntrustedValue(phaserSpec)}" must be pinned to an exact semver (x.y.z, no ^ or ~).`,
        );
      }

      const packagesField = lock['packages'];
      if (!isPlainObject(packagesField)) {
        errors.push('package-lock.json#packages must be a plain object.');
      } else {
        lockPackagesMap = packagesField;
        const rootEntry = packagesField[''];
        if (!isPlainObject(rootEntry)) {
          errors.push('package-lock.json#packages[""] root entry is missing.');
        } else {
          if (pkgName !== null && rootEntry['name'] !== pkgName) {
            errors.push(
              `package-lock.json#packages[""].name="${formatUntrustedValue(rootEntry['name'])}" does not match package.json#name="${pkgName}".`,
            );
          }
          if (pkgVer !== null && rootEntry['version'] !== pkgVer) {
            errors.push(
              `package-lock.json#packages[""].version="${formatUntrustedValue(rootEntry['version'])}" does not match package.json#version="${pkgVer}".`,
            );
          }
          const pkgEngines = isPlainObject(pkg['engines']) ? pkg['engines']['node'] : undefined;
          const lockEngines = isPlainObject(rootEntry['engines']) ? rootEntry['engines']['node'] : undefined;
          if (typeof pkgEngines !== 'string' || pkgEngines.trim().length === 0) {
            errors.push('package.json#engines.node must be a non-empty string.');
          } else if (lockEngines !== pkgEngines) {
            errors.push(
              `engines.node mismatch: package.json="${pkgEngines}" vs package-lock.json="${formatUntrustedValue(lockEngines)}".`,
            );
          }
          for (const d of stringMapsEqual(pkg['dependencies'], rootEntry['dependencies'], 'dependencies')) {
            errors.push(d);
          }
          for (const d of stringMapsEqual(pkg['devDependencies'], rootEntry['devDependencies'], 'devDependencies')) {
            errors.push(d);
          }
        }

        const phaserLockEntry = packagesField['node_modules/phaser'];
        const phaserLockVer = isPlainObject(phaserLockEntry) ? phaserLockEntry['version'] : undefined;
        if (typeof phaserSpec === 'string' && EXACT_SEMVER_RE.test(phaserSpec)) {
          if (phaserLockVer !== phaserSpec) {
            errors.push(
              `package-lock.json#packages["node_modules/phaser"].version="${formatUntrustedValue(phaserLockVer)}" does not match pinned phaser="${phaserSpec}".`,
            );
          }
        }
      }

      if (errors.length === 0 && typeof phaserSpec === 'string' && pkgName !== null && pkgVer !== null) {
        details.push(
          `${pkgName}@${pkgVer} synced with lockfileVersion=${String(lockfileVersion)} (phaser=${phaserSpec} exact pin).`,
        );
      }
    }

    if (errors.length > 0) {
      for (const e of errors) {
        details.push(e);
      }
      remediation.push('Sync package.json and package-lock.json cleanly (never float phaser) and run `npm ci`.');
    }

    const status: DoctorCheckStatus = errors.length === 0 ? 'passed' : 'failed';
    checks.push({
      id: 'manifest-lock-sync',
      label: 'Manifest & lockfile sync + exact phaser pin',
      status,
      ok: status !== 'failed',
      durationMs: roundMs(performance.now() - t0),
      summary:
        status === 'passed'
          ? 'PASS (package.json <-> package-lock.json synced)'
          : `FAIL (${errors.length} issue(s))`,
      details,
      remediation,
    });
  }

  // Check 3: installed-toolchain
  checkAborted();
  {
    const t0 = performance.now();
    const errors: string[] = [];
    const details: string[] = [];
    const remediation: string[] = [];

    const corePackages = ['phaser', 'vite', 'vitest', 'typescript'] as const;
    const verifiedVersions: string[] = [];

    for (const pkgName of corePackages) {
      checkAborted();
      const installedPkgPath = path.join(resolvedRepoRoot, 'node_modules', pkgName, 'package.json');
      const installedRes = readJsonStrictBounded(
        installedPkgPath,
        MAX_DOCTOR_PACKAGE_JSON_BYTES,
        `node_modules/${pkgName}/package.json`,
      );
      if (!installedRes.ok) {
        errors.push(installedRes.error);
        continue;
      }
      const installedVer = installedRes.value['version'];
      if (typeof installedVer !== 'string' || installedVer.trim().length === 0) {
        errors.push(`node_modules/${pkgName}/package.json has invalid version.`);
        continue;
      }
      if (lockPackagesMap !== null) {
        const lockEntry = lockPackagesMap[`node_modules/${pkgName}`];
        const expectedVer = isPlainObject(lockEntry) ? lockEntry['version'] : undefined;
        if (typeof expectedVer !== 'string' || expectedVer.trim().length === 0) {
          errors.push(`package-lock.json missing packages["node_modules/${pkgName}"].version.`);
        } else if (installedVer !== expectedVer) {
          errors.push(
            `Installed ${pkgName}@${installedVer} does not match package-lock.json ${pkgName}@${expectedVer}.`,
          );
        } else {
          verifiedVersions.push(`${pkgName}@${installedVer}`);
        }
      } else {
        verifiedVersions.push(`${pkgName}@${installedVer}`);
      }
    }

    const requiredEntrypoints = [
      'node_modules/phaser/src/phaser-core.js',
      'tools/release/phaser-slim.cjs',
      'node_modules/typescript/bin/tsc',
      'node_modules/vitest/vitest.mjs',
      'node_modules/vite/bin/vite.js',
      'tools/balance/ts-loader.mjs',
      'vite.config.ts',
      'vitest.config.ts',
    ] as const;

    for (const rel of requiredEntrypoints) {
      checkAborted();
      const full = path.join(resolvedRepoRoot, ...rel.split('/'));
      const entryRes = checkRegularNonEmptyFile(full, rel);
      if (!entryRes.ok) {
        errors.push(entryRes.error);
      }
    }

    checkAborted();
    try {
      const repoNodeModulesDir = path.join(resolvedRepoRoot, 'node_modules');
      const repoRequire = createRequire(path.join(resolvedRepoRoot, 'package.json'));
      const resolvedRolldown = repoRequire.resolve('rolldown/experimental');
      if (
        !isSameOrSubpath(repoNodeModulesDir, resolvedRolldown) ||
        !isSameOrSubpath(safeRealpath(repoNodeModulesDir), safeRealpath(resolvedRolldown))
      ) {
        errors.push('rolldown/experimental resolved outside repository node_modules.');
      } else {
        const rolldownFileRes = checkRegularNonEmptyFile(resolvedRolldown, 'rolldown/experimental');
        if (!rolldownFileRes.ok) {
          errors.push(rolldownFileRes.error);
        } else {
          const rolldownExp: unknown = repoRequire(resolvedRolldown);
          if (!isPlainObject(rolldownExp) || typeof rolldownExp['parseSync'] !== 'function') {
            errors.push('rolldown/experimental does not export required parseSync() AST parser.');
          }
        }
      }
    } catch (err: unknown) {
      errors.push(`Failed loading rolldown/experimental parseSync from "${resolvedRepoRoot}": ${formatUnknownError(err)}`);
    }

    if (errors.length === 0) {
      details.push(
        `Verified toolchain: ${verifiedVersions.join(', ')} + ${requiredEntrypoints.length} entrypoints + rolldown parseSync.`,
      );
    } else {
      for (const e of errors) {
        details.push(e);
      }
      remediation.push('Run `npm ci` to restore the exact locked toolchain and entrypoints.');
    }

    const status: DoctorCheckStatus = errors.length === 0 ? 'passed' : 'failed';
    checks.push({
      id: 'installed-toolchain',
      label: 'Installed toolchain versions & entrypoints',
      status,
      ok: status !== 'failed',
      durationMs: roundMs(performance.now() - t0),
      summary:
        status === 'passed'
          ? `PASS (${verifiedVersions.join(', ')})`
          : `FAIL (${errors.length} issue(s))`,
      details,
      remediation,
    });
  }

  // Check 4: host-env
  checkAborted();
  {
    const t0 = performance.now();
    const details: string[] = [];
    const remediation: string[] = [];
    let status: DoctorCheckStatus = 'passed';

    const innerRaw = envSnapshot['NIGHTCODEX_PREFLIGHT_INNER']?.trim().toLowerCase() ?? '';
    if (innerRaw === '1' || innerRaw === 'true') {
      status = 'failed';
      details.push(
        `NIGHTCODEX_PREFLIGHT_INNER="${envSnapshot['NIGHTCODEX_PREFLIGHT_INNER'] ?? ''}" is set; verify:release and release:cut refuse recursive execution.`,
      );
      remediation.push('Unset NIGHTCODEX_PREFLIGHT_INNER before running release commands.');
    }

    const storeDir = envSnapshot['npm_config_store_dir']?.trim() ?? '';
    if (storeDir.length > 0) {
      if (status === 'passed') {
        status = 'warned';
      }
      details.push(
        'Host environment sets npm_config_store_dir; npm 11 prints harmless `Unknown env config "store-dir"` warnings to stderr.',
      );
      remediation.push('Unset npm_config_store_dir in CI shells for clean npm stderr.');
    }

    const nodeOptions = envSnapshot['NODE_OPTIONS'] ?? '';
    const tokens = nodeOptions.trim().length > 0 ? nodeOptions.trim().split(/\s+/) : [];
    const forcesWebstorage = tokens.some(
      (tok) => tok === '--experimental-webstorage' || tok.startsWith('--experimental-webstorage='),
    );
    if (forcesWebstorage) {
      if (status === 'passed') {
        status = 'warned';
      }
      details.push(
        'NODE_OPTIONS explicitly forces --experimental-webstorage, which may trigger ExperimentalWarning in Node workers.',
      );
      remediation.push('Remove --experimental-webstorage from NODE_OPTIONS.');
    }

    if (details.length === 0) {
      details.push('No blocking or noisy host environment variables detected.');
    }

    const summary =
      status === 'passed'
        ? 'PASS (clean host environment)'
        : status === 'warned'
          ? `WARN (${details.length} host env warning(s))`
          : 'FAIL (NIGHTCODEX_PREFLIGHT_INNER is set)';

    checks.push({
      id: 'host-env',
      label: 'Host environment hygiene',
      status,
      ok: status !== 'failed',
      durationMs: roundMs(performance.now() - t0),
      summary,
      details,
      remediation,
    });
  }

  // Check 5: git-worktree
  checkAborted();
  {
    const t0 = performance.now();
    const details: string[] = [];
    const remediation: string[] = [];
    let status: DoctorCheckStatus = 'passed';
    let summary = 'PASS';

    const gitRes = await runGitStatusFn(resolvedRepoRoot, gitTimeoutMs, validatedSignal);
    checkAborted();

    if (!gitRes.ok) {
      status = requireCleanGit ? 'failed' : 'warned';
      const errMsg = gitRes.error ?? 'Unable to inspect git working tree.';
      details.push(errMsg);
      remediation.push('Ensure git is installed and repoRoot is a valid git worktree.');
      summary = status === 'failed' ? 'FAIL (git unavailable)' : 'WARN (git unavailable)';
    } else if (gitRes.dirtyLines.length > 0) {
      status = requireCleanGit ? 'failed' : 'warned';
      const branchLabel = gitRes.branch !== null ? ` on ${gitRes.branch}` : '';
      details.push(
        `Working tree${branchLabel} has ${gitRes.dirtyLines.length} uncommitted/untracked entry(ies).`,
      );
      for (const line of gitRes.dirtyLines.slice(0, 12)) {
        details.push(line);
      }
      if (gitRes.dirtyLines.length > 12) {
        details.push(`... (+${gitRes.dirtyLines.length - 12} more)`);
      }
      remediation.push('Commit, stash, or clean local changes before cutting a final release.');
      summary =
        status === 'failed'
          ? `FAIL (${gitRes.dirtyLines.length} dirty entry(ies)${branchLabel})`
          : `WARN (${gitRes.dirtyLines.length} dirty entry(ies)${branchLabel})`;
    } else {
      const branchLabel = gitRes.branch !== null ? `branch=${gitRes.branch}, ` : '';
      details.push(`Git working tree is clean (${branchLabel}0 modified/untracked files).`);
      summary = `PASS (${branchLabel}clean)`;
    }

    checks.push({
      id: 'git-worktree',
      label: 'Git working tree cleanliness',
      status,
      ok: status !== 'failed',
      durationMs: roundMs(performance.now() - t0),
      summary,
      details,
      remediation,
    });
  }

  // Check 6: smoke-readiness
  checkAborted();
  let effectiveChromePath: string | null = null;
  if (!checkSmoke) {
    checks.push({
      id: 'smoke-readiness',
      label: 'Preview smoke Chrome & loopback port readiness',
      status: 'skipped',
      ok: true,
      durationMs: 0,
      summary: 'SKIPPED (pass --check-smoke to probe Chrome & loopback port)',
      details: [],
      remediation: [],
    });
  } else {
    const t0 = performance.now();
    const errors: string[] = [];
    const details: string[] = [];
    const remediation: string[] = [];

    const rawEnvChrome = envSnapshot['CHROME_PATH'];
    let resolvedChrome: string | null = explicitChromePath;
    let chromeSource = 'explicit --chrome-path';
    if (resolvedChrome === null && rawEnvChrome !== undefined) {
      chromeSource = 'CHROME_PATH';
      if (CONTROL_CHARS_RE.test(rawEnvChrome)) {
        errors.push('CHROME_PATH contains forbidden ASCII control characters.');
        remediation.push('Fix CHROME_PATH or pass a valid --chrome-path <path>.');
      } else if (rawEnvChrome.trim().length === 0) {
        errors.push(
          'CHROME_PATH is set to an empty or whitespace-only string; smoke:preview (tools/playtest/cdp.ts) uses CHROME_PATH verbatim and will fail.',
        );
        remediation.push('Unset CHROME_PATH or set it to a valid Chrome executable path.');
      } else if (rawEnvChrome !== rawEnvChrome.trim()) {
        errors.push(
          'CHROME_PATH contains leading or trailing whitespace; smoke:preview (tools/playtest/cdp.ts) uses CHROME_PATH verbatim and will fail.',
        );
        remediation.push('Remove leading/trailing spaces from CHROME_PATH or pass --chrome-path <path>.');
      } else if (
        rawEnvChrome.endsWith('/') ||
        rawEnvChrome.endsWith('\\') ||
        /(?:^|[/\\])\.\.?$/.test(rawEnvChrome)
      ) {
        errors.push('CHROME_PATH must point to a Chrome executable file, not a directory.');
        remediation.push('Set CHROME_PATH to a regular Chrome executable file or pass --chrome-path <path>.');
      } else {
        try {
          assertSafeDoctorPath(rawEnvChrome, rawEnvChrome, 'CHROME_PATH');
          // Match tools/playtest/cdp.ts & parseDoctorCliArgs: resolve relative CHROME_PATH against cwd.
          resolvedChrome = path.resolve(effectiveCwd, rawEnvChrome);
          assertSafeDoctorPath(resolvedChrome, rawEnvChrome, 'CHROME_PATH');
        } catch (err: unknown) {
          errors.push(formatUnknownError(err));
          remediation.push('Fix CHROME_PATH or pass a valid --chrome-path <path>.');
        }
      }
    } else if (resolvedChrome === null) {
      if (platform === 'win32') {
        chromeSource = 'platform default (win32)';
        resolvedChrome = DEFAULT_WINDOWS_CHROME_PATH;
      } else {
        chromeSource = `platform default (${platform})`;
        const suggested = resolveDefaultChromePathForPlatform(platform);
        errors.push(
          `On ${platform}, smoke:preview (tools/playtest/cdp.ts) uses a Windows-only built-in default and requires CHROME_PATH to be set explicitly.`,
        );
        remediation.push(`Set CHROME_PATH="${suggested}" or pass --chrome-path <path>.`);
      }
    }

    effectiveChromePath = resolvedChrome;
    if (resolvedChrome !== null) {
      const chromeFileRes = checkChromeExecutableFile(
        resolvedChrome,
        `Chrome binary (${chromeSource})`,
        platform,
        resolvedRepoRoot,
      );
      if (!chromeFileRes.ok) {
        errors.push(chromeFileRes.error);
        remediation.push('Install Chrome or pass --chrome-path <path> / set CHROME_PATH.');
      } else {
        if (platform !== 'win32') {
          try {
            fs.accessSync(resolvedChrome, fs.constants.X_OK);
          } catch (err: unknown) {
            errors.push(`Chrome binary (${chromeSource}) is not executable (${formatUnknownError(err)}).`);
            remediation.push('Grant execute permissions to the Chrome binary or choose an executable Chrome path.');
          }
        }
        const passNotes: string[] = [];
        if (errors.length === 0) {
          passNotes.push(`Chrome binary verified (${chromeSource}, ${chromeFileRes.bytes} B regular file).`);
        }
        for (const note of passNotes) {
          // Recorded after errors below so details[0] always reflects real failures first.
          details.push(note);
        }
      }
    }

    const passingSubCheckNotes = details.splice(0, details.length);
    checkAborted();
    const portRes = await checkPortFreeFn(smokePort, validatedSignal);
    checkAborted();
    if (!portRes.free) {
      errors.push(portRes.error ?? `Loopback port 127.0.0.1:${smokePort} is unavailable.`);
      remediation.push(
        `Stop the process bound to 127.0.0.1:${smokePort} or pass an isolated --smoke-port (e.g. 16796) to smoke:preview / release:cut.`,
      );
    } else {
      passingSubCheckNotes.push(`Loopback port 127.0.0.1:${smokePort} is free and bindable.`);
    }

    for (const e of errors) {
      details.push(e);
    }
    for (const note of passingSubCheckNotes) {
      details.push(note);
    }

    const status: DoctorCheckStatus = errors.length === 0 ? 'passed' : 'failed';
    checks.push({
      id: 'smoke-readiness',
      label: 'Preview smoke Chrome & loopback port readiness',
      status,
      ok: status !== 'failed',
      durationMs: roundMs(performance.now() - t0),
      summary:
        status === 'passed'
          ? `PASS (Chrome ready, 127.0.0.1:${smokePort} free)`
          : `FAIL (${errors.length} issue(s))`,
      details,
      remediation,
    });
  }

  let passedCount = 0;
  let warnedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  const failureReasons: string[] = [];
  const warnings: string[] = [];

  for (const c of checks) {
    if (c.status === 'passed') {
      passedCount += 1;
    } else if (c.status === 'warned') {
      warnedCount += 1;
      warnings.push(`[${c.id}] ${c.summary}`);
    } else if (c.status === 'failed') {
      failedCount += 1;
      const firstDetail = c.details[0];
      failureReasons.push(
        `[${c.id}] ${c.summary}${firstDetail !== undefined ? `: ${firstDetail}` : ''}`,
      );
    } else {
      skippedCount += 1;
    }
  }

  return {
    ok: failedCount === 0,
    repoRoot: resolvedRepoRoot,
    nodeVersion,
    platform,
    requireCleanGit,
    checkSmoke,
    smokePort: checkSmoke ? smokePort : null,
    chromePath: checkSmoke ? effectiveChromePath : null,
    wallDurationMs: roundMs(performance.now() - wallStart),
    passedCount,
    warnedCount,
    failedCount,
    skippedCount,
    checks,
    failureReasons,
    warnings,
  };
}

export function formatDoctorUsage(): string {
  return [
    'Usage: node --import ./tools/balance/ts-loader.mjs tools/release/doctor.ts [options]',
    '',
    'Fast (<300 ms), strictly read-only release environment & readiness doctor:',
    '  1. node-runtime        Verify Node.js version against package.json#engines.node & webstorage opt-out',
    '  2. manifest-lock-sync  Verify package.json <-> package-lock.json sync & exact phaser pin',
    '  3. installed-toolchain Verify node_modules/{phaser,vite,vitest,typescript}, entrypoints & rolldown AST',
    '  4. host-env            Flag recursive NIGHTCODEX_PREFLIGHT_INNER and noisy host env vars',
    '  5. git-worktree        Check git working tree cleanliness (warn by default; fail with --require-clean-git)',
    '  6. smoke-readiness     (Optional) Verify Chrome binary & loopback port bindability',
    '',
    'Options:',
    '  --require-clean-git         Fail if git working tree is dirty or git is unavailable',
    '  --check-smoke               Enable Chrome binary & 127.0.0.1:<smokePort> bindability check',
    `  --smoke-port <1024..65535>  Loopback port to probe (default: ${DEFAULT_DOCTOR_SMOKE_PORT}; requires --check-smoke)`,
    '  --chrome-path <path>        Explicit Chrome binary path override (requires --check-smoke)',
    '  --format <text|markdown>    Output format (default: text; mutually exclusive with --json)',
    '  --json                      Emit machine-readable ReleaseDoctorReport JSON to stdout',
    '  -h, --help                  Show this help message',
  ].join('\n');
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

interface SnapshottedDoctorCheck {
  readonly id: string;
  readonly label: string;
  readonly status: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly details: readonly string[];
  readonly remediation: readonly string[];
}

interface SnapshottedDoctorReport {
  readonly ok: boolean;
  readonly repoRoot: string;
  readonly nodeVersion: string;
  readonly platform: string;
  readonly requireCleanGit: boolean;
  readonly checkSmoke: boolean;
  readonly smokePort: number | null;
  readonly chromePath: string | null;
  readonly wallDurationMs: number;
  readonly passedCount: number;
  readonly warnedCount: number;
  readonly failedCount: number;
  readonly skippedCount: number;
  readonly checks: readonly SnapshottedDoctorCheck[];
  readonly failureReasons: readonly string[];
  readonly warnings: readonly string[];
}

function snapshotDenseStringArray(value: unknown, label: string): readonly string[] {
  const entries = safeReadDenseArray(value, label);
  const out: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const item: unknown = entries[i];
    out.push(typeof item === 'string' ? item : formatUntrustedValue(item));
  }
  return out;
}

function snapshotDoctorReport(rawReport: unknown): SnapshottedDoctorReport {
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release doctor report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release doctor report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release doctor report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const rawRequireCleanGit = safeReadProp(
    rawReport,
    'requireCleanGit',
    'release doctor report.requireCleanGit',
  );
  if (typeof rawRequireCleanGit !== 'boolean') {
    throw new Error(
      `Invalid release doctor report.requireCleanGit "${formatUntrustedValue(rawRequireCleanGit)}" (expected boolean).`,
    );
  }
  const rawCheckSmoke = safeReadProp(rawReport, 'checkSmoke', 'release doctor report.checkSmoke');
  if (typeof rawCheckSmoke !== 'boolean') {
    throw new Error(
      `Invalid release doctor report.checkSmoke "${formatUntrustedValue(rawCheckSmoke)}" (expected boolean).`,
    );
  }

  const rawChecks = safeReadDenseArray(
    safeReadProp(rawReport, 'checks', 'release doctor report.checks'),
    'release doctor report.checks',
  );
  const checks: SnapshottedDoctorCheck[] = [];
  for (let i = 0; i < rawChecks.length; i += 1) {
    const rawItem: unknown = rawChecks[i];
    if (!isPlainObject(rawItem)) {
      throw new Error(
        `Invalid release doctor report.checks[${i}] "${formatUntrustedValue(rawItem)}" (expected plain object).`,
      );
    }
    const itemOk = safeReadProp(rawItem, 'ok', `release doctor report.checks[${i}].ok`);
    if (typeof itemOk !== 'boolean') {
      throw new Error(
        `Invalid release doctor report.checks[${i}].ok "${formatUntrustedValue(itemOk)}" (expected boolean).`,
      );
    }
    const rawDur = safeReadProp(
      rawItem,
      'durationMs',
      `release doctor report.checks[${i}].durationMs`,
    );
    checks.push({
      id: formatUntrustedValue(safeReadProp(rawItem, 'id', `release doctor report.checks[${i}].id`)),
      label: formatUntrustedValue(
        safeReadProp(rawItem, 'label', `release doctor report.checks[${i}].label`),
      ),
      status: formatUntrustedValue(
        safeReadProp(rawItem, 'status', `release doctor report.checks[${i}].status`),
      ),
      ok: itemOk,
      durationMs:
        typeof rawDur === 'number' && Number.isFinite(rawDur) ? normalizeZero(rawDur) : Number.NaN,
      summary: formatUntrustedValue(
        safeReadProp(rawItem, 'summary', `release doctor report.checks[${i}].summary`),
      ),
      details: snapshotDenseStringArray(
        safeReadProp(rawItem, 'details', `report.checks[${i}].details`),
        `report.checks[${i}].details`,
      ),
      remediation: snapshotDenseStringArray(
        safeReadProp(rawItem, 'remediation', `report.checks[${i}].remediation`),
        `report.checks[${i}].remediation`,
      ),
    });
  }

  const rawWall = safeReadProp(rawReport, 'wallDurationMs', 'release doctor report.wallDurationMs');
  const rawPort = safeReadProp(rawReport, 'smokePort', 'release doctor report.smokePort');
  const rawChrome = safeReadProp(rawReport, 'chromePath', 'release doctor report.chromePath');
  const toSafeCount = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) ? normalizeZero(v) : Number.NaN;

  return {
    ok: rawOk,
    repoRoot: formatUntrustedValue(safeReadProp(rawReport, 'repoRoot', 'release doctor report.repoRoot')),
    nodeVersion: formatUntrustedValue(
      safeReadProp(rawReport, 'nodeVersion', 'release doctor report.nodeVersion'),
    ),
    platform: formatUntrustedValue(safeReadProp(rawReport, 'platform', 'release doctor report.platform')),
    requireCleanGit: rawRequireCleanGit,
    checkSmoke: rawCheckSmoke,
    smokePort: typeof rawPort === 'number' && Number.isFinite(rawPort) ? normalizeZero(rawPort) : null,
    chromePath: typeof rawChrome === 'string' && rawChrome.length > 0 ? rawChrome : null,
    wallDurationMs:
      typeof rawWall === 'number' && Number.isFinite(rawWall) ? normalizeZero(rawWall) : Number.NaN,
    passedCount: toSafeCount(
      safeReadProp(rawReport, 'passedCount', 'release doctor report.passedCount'),
    ),
    warnedCount: toSafeCount(
      safeReadProp(rawReport, 'warnedCount', 'release doctor report.warnedCount'),
    ),
    failedCount: toSafeCount(
      safeReadProp(rawReport, 'failedCount', 'release doctor report.failedCount'),
    ),
    skippedCount: toSafeCount(
      safeReadProp(rawReport, 'skippedCount', 'release doctor report.skippedCount'),
    ),
    checks,
    failureReasons: snapshotDenseStringArray(
      safeReadProp(rawReport, 'failureReasons', 'report.failureReasons'),
      'report.failureReasons',
    ),
    warnings: snapshotDenseStringArray(
      safeReadProp(rawReport, 'warnings', 'report.warnings'),
      'report.warnings',
    ),
  };
}

function formatDoctorDurationMs(ms: number, digits: number): string {
  const formatted = formatFiniteFixedNoNegZero(ms, digits);
  return formatted === 'n/a' ? 'n/a' : `${formatted} ms`;
}

function formatDoctorCount(count: number): string {
  return Number.isFinite(count) ? String(normalizeZero(count)) : 'n/a';
}

export function formatDoctorHumanReport(report: ReleaseDoctorReport): string {
  const snap = snapshotDoctorReport(report);
  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Doctor — ${snap.ok ? 'PASS' : 'FAIL'} (${formatDoctorDurationMs(snap.wallDurationMs, 2)})`,
  );
  lines.push(`Repo Root  : ${snap.repoRoot}`);
  lines.push(`Runtime    : Node v${snap.nodeVersion} (${snap.platform})`);
  lines.push(
    `Summary    : passed=${formatDoctorCount(snap.passedCount)}, warned=${formatDoctorCount(snap.warnedCount)}, failed=${formatDoctorCount(snap.failedCount)}, skipped=${formatDoctorCount(snap.skippedCount)}`,
  );
  if (snap.checkSmoke) {
    lines.push(`Smoke Port : 127.0.0.1:${String(snap.smokePort ?? DEFAULT_DOCTOR_SMOKE_PORT)}`);
    if (snap.chromePath !== null) {
      lines.push(`Chrome     : ${snap.chromePath}`);
    }
  }
  lines.push('');

  let maxIdLen = 19;
  for (const check of snap.checks) {
    if (check.id.length > maxIdLen) {
      maxIdLen = check.id.length;
    }
  }
  const idWidth = maxIdLen + 2;

  for (const check of snap.checks) {
    const tag =
      check.status === 'passed'
        ? 'PASS'
        : check.status === 'warned'
          ? 'WARN'
          : check.status === 'failed'
            ? 'FAIL'
            : 'SKIP';
    lines.push(
      `  [${tag}] ${check.id.padEnd(idWidth)} ${formatDoctorDurationMs(check.durationMs, 1).padStart(9)}  ${check.summary}`,
    );
    if (check.status === 'failed' || check.status === 'warned') {
      for (const detail of check.details.slice(0, 12)) {
        lines.push(`         -> ${detail}`);
      }
      for (const tip of check.remediation.slice(0, 6)) {
        lines.push(`         fix: ${tip}`);
      }
    }
  }

  if (snap.failureReasons.length > 0) {
    lines.push('');
    lines.push(`Failures (${snap.failureReasons.length}):`);
    for (const reason of snap.failureReasons) {
      lines.push(`  - ${reason}`);
    }
  }

  return lines.join('\n');
}

export function formatDoctorMarkdownReport(
  report: ReleaseDoctorReport,
  options?: FormatDoctorMarkdownOptions,
): string {
  const snap = snapshotDoctorReport(report);
  let includePaths = false;
  if (options !== undefined) {
    const rawOptions: unknown = options;
    if (!isPlainObject(rawOptions)) {
      throw new Error(
        `Invalid formatDoctorMarkdownReport options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
      );
    }
    const rawIncludePaths = safeReadProp(
      rawOptions,
      'includePaths',
      'formatDoctorMarkdownReport options.includePaths',
    );
    if (rawIncludePaths !== undefined) {
      if (typeof rawIncludePaths !== 'boolean') {
        throw new Error(
          `Invalid includePaths "${formatUntrustedValue(rawIncludePaths)}" (expected boolean).`,
        );
      }
      includePaths = rawIncludePaths;
    }
  }

  const lines: string[] = [];
  const overall = snap.ok ? 'PASS' : 'FAIL';
  lines.push(`# Nightcodex Release Doctor — ${overall}`);
  lines.push('');
  lines.push(`- **Status**: \`${overall}\` (${formatDoctorDurationMs(snap.wallDurationMs, 2)})`);
  lines.push(
    `- **Runtime**: ${sanitizeMdCodeSpan(`Node v${snap.nodeVersion}`)} (${sanitizeMdCodeSpan(snap.platform)})`,
  );
  lines.push(
    `- **Counts**: passed=\`${formatDoctorCount(snap.passedCount)}\`, warned=\`${formatDoctorCount(snap.warnedCount)}\`, failed=\`${formatDoctorCount(snap.failedCount)}\`, skipped=\`${formatDoctorCount(snap.skippedCount)}\``,
  );
  if (includePaths) {
    lines.push(`- **Repo Root**: ${sanitizeMdCodeSpan(snap.repoRoot)}`);
    if (snap.chromePath !== null) {
      lines.push(`- **Chrome**: ${sanitizeMdCodeSpan(snap.chromePath)}`);
    }
  }
  if (snap.checkSmoke && snap.smokePort !== null) {
    lines.push(`- **Smoke Port**: ${sanitizeMdCodeSpan(`127.0.0.1:${snap.smokePort}`)}`);
  }

  const redactMdText: (raw: string) => string = includePaths
    ? (raw: string): string => raw
    : createMarkdownHostPathRedactor(
        [
          { path: snap.chromePath, token: '<chromePath>' },
          { path: snap.repoRoot, token: '<repoRoot>' },
        ],
        snap.platform === 'win32',
      );

  lines.push('');
  lines.push('## Checks');
  lines.push('');
  lines.push('| Check | Status | Duration | Summary |');
  lines.push('| --- | --- | ---: | --- |');
  for (const check of snap.checks) {
    const tag =
      check.status === 'passed'
        ? 'PASS'
        : check.status === 'warned'
          ? 'WARN'
          : check.status === 'failed'
            ? 'FAIL'
            : 'SKIP';
    lines.push(
      `| ${sanitizeMdTableCodeCell(check.id)} | \`${tag}\` | ${formatDoctorDurationMs(check.durationMs, 1)} | ${sanitizeMdTableCell(redactMdText(check.summary))} |`,
    );
  }

  const actionable = snap.checks.filter((c) => c.status === 'failed' || c.status === 'warned');
  if (actionable.length > 0) {
    lines.push('');
    lines.push('## Findings & Remediation');
    for (const check of actionable) {
      lines.push('');
      lines.push(`### ${sanitizeMdCodeSpan(check.id)} (${check.status === 'failed' ? 'FAIL' : 'WARN'})`);
      for (const detail of check.details.slice(0, 12)) {
        lines.push(`- ${sanitizeMdPlainText(redactMdText(detail))}`);
      }
      for (const tip of check.remediation.slice(0, 6)) {
        lines.push(`- **Remediation**: ${sanitizeMdPlainText(redactMdText(tip))}`);
      }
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

async function runCli(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_DOCTOR_FLAGS);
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
    const cliOptions = parseDoctorCliArgs(rawArgs, process.cwd());
    if (cliOptions.help) {
      process.stdout.write(`${formatDoctorUsage()}\n`);
      return;
    }

    const report = await runReleaseDoctor({
      repoRoot: REPO_ROOT,
      requireCleanGit: cliOptions.requireCleanGit,
      checkSmoke: cliOptions.checkSmoke,
      smokePort: cliOptions.smokePort,
      chromePath: cliOptions.chromePath,
      signal: abortController.signal,
    });

    if (cliOptions.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (cliOptions.format === 'markdown') {
      process.stdout.write(formatDoctorMarkdownReport(report));
    } else {
      process.stdout.write(`${formatDoctorHumanReport(report)}\n`);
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
