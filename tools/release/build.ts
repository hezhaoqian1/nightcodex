import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { types as utilTypes } from 'node:util';
import zlib from 'node:zlib';
import type { UserConfig } from 'vite';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

const BUILD_MANIFEST_FILENAME = 'build-manifest.json';
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const WINDOWS_ILLEGAL_SEGMENT_CHARS_RE = /[<>"|?*]/;
export const DEFAULT_MAX_ARTIFACT_READ_BYTES = 64 * 1024 * 1024; // 64 MiB per-file safety cap
const MAX_BUILD_MANIFEST_TOTAL_BYTES = 256 * 1024 * 1024; // 256 MiB cumulative dist cap
const OPEN_READONLY_NOFOLLOW =
  fs.constants.O_RDONLY |
  (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);

export interface SafeBoundedReadOptions {
  readonly filePath: string;
  readonly maxBytes: number;
  readonly minBytes?: number;
  readonly label: string;
  readonly expectedStat?: fs.BigIntStats;
}

export type SafeBoundedReadResult =
  | { readonly ok: true; readonly buffer: Buffer; readonly stat: fs.BigIntStats }
  | { readonly ok: false; readonly error: string; readonly code?: string };

export function isSafeArray(value: unknown): value is readonly unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  try {
    return !Array.isArray(value);
  } catch {
    return false;
  }
}

export function isSafeBuffer(value: unknown): value is Buffer {
  try {
    return utilTypes.isUint8Array(value) && Buffer.isBuffer(value);
  } catch {
    return false;
  }
}

const TYPED_ARRAY_PROTO: unknown = Object.getPrototypeOf(Uint8Array.prototype);
const TYPED_ARRAY_BUFFER_GETTER =
  typeof TYPED_ARRAY_PROTO === 'object' && TYPED_ARRAY_PROTO !== null
    ? Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'buffer')?.get
    : undefined;
const TYPED_ARRAY_BYTE_OFFSET_GETTER =
  typeof TYPED_ARRAY_PROTO === 'object' && TYPED_ARRAY_PROTO !== null
    ? Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteOffset')?.get
    : undefined;
const TYPED_ARRAY_BYTE_LENGTH_GETTER =
  typeof TYPED_ARRAY_PROTO === 'object' && TYPED_ARRAY_PROTO !== null
    ? Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTO, 'byteLength')?.get
    : undefined;
const ARRAY_BUFFER_DETACHED_GETTER = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  'detached',
)?.get;

export function toSafeBufferView(value: unknown): Buffer | null {
  if (!isSafeBuffer(value)) {
    return null;
  }
  if (
    TYPED_ARRAY_BUFFER_GETTER === undefined ||
    TYPED_ARRAY_BYTE_OFFSET_GETTER === undefined ||
    TYPED_ARRAY_BYTE_LENGTH_GETTER === undefined
  ) {
    return null;
  }
  try {
    const rawBuffer: unknown = TYPED_ARRAY_BUFFER_GETTER.call(value);
    const rawByteOffset: unknown = TYPED_ARRAY_BYTE_OFFSET_GETTER.call(value);
    const rawByteLength: unknown = TYPED_ARRAY_BYTE_LENGTH_GETTER.call(value);
    if (
      (!utilTypes.isArrayBuffer(rawBuffer) && !utilTypes.isSharedArrayBuffer(rawBuffer)) ||
      typeof rawByteOffset !== 'number' ||
      typeof rawByteLength !== 'number' ||
      !Number.isSafeInteger(rawByteOffset) ||
      !Number.isSafeInteger(rawByteLength) ||
      rawByteOffset < 0 ||
      rawByteLength < 0
    ) {
      return null;
    }
    if (
      utilTypes.isArrayBuffer(rawBuffer) &&
      ARRAY_BUFFER_DETACHED_GETTER !== undefined &&
      ARRAY_BUFFER_DETACHED_GETTER.call(rawBuffer) === true
    ) {
      return null;
    }
    return Buffer.from(rawBuffer as ArrayBufferLike, rawByteOffset, rawByteLength);
  } catch {
    return null;
  }
}

export const MAX_SAFE_CLI_ARGV_LENGTH = 100_000;
export const MAX_SAFE_RELEASE_ARRAY_LENGTH = 1_000_000;

export function safeReadProp(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  label: string,
): unknown {
  try {
    return obj[key];
  } catch (err: unknown) {
    throw new Error(`Invalid ${label}: failed reading property (${formatUnknownError(err)}).`);
  }
}

export function safeReadDenseArray(
  raw: unknown,
  label: string,
  maxLength: number = MAX_SAFE_RELEASE_ARRAY_LENGTH,
): readonly unknown[] {
  if (!isSafeArray(raw)) {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(raw)}" (expected array).`);
  }
  let rawLen: unknown;
  try {
    rawLen = raw.length;
  } catch (err: unknown) {
    throw new Error(`Invalid ${label}: failed reading length (${formatUnknownError(err)}).`);
  }
  if (
    typeof rawLen !== 'number' ||
    !Number.isSafeInteger(rawLen) ||
    rawLen < 0 ||
    rawLen > maxLength
  ) {
    throw new Error(
      `Invalid ${label}.length "${formatUntrustedValue(rawLen)}" (expected safe integer in [0, ${maxLength}]).`,
    );
  }
  const entries: unknown[] = [];
  for (let i = 0; i < rawLen; i += 1) {
    let hasIdx: boolean;
    try {
      hasIdx = i in raw;
    } catch (err: unknown) {
      throw new Error(
        `Invalid ${label}[${i}]: failed checking index (${formatUnknownError(err)}).`,
      );
    }
    if (!hasIdx) {
      throw new Error(`Invalid ${label}[${i}] (sparse array hole is forbidden).`);
    }
    let item: unknown;
    try {
      item = raw[i];
    } catch (err: unknown) {
      throw new Error(
        `Invalid ${label}[${i}]: failed reading element (${formatUnknownError(err)}).`,
      );
    }
    entries.push(item);
  }
  return entries;
}

export function formatFiniteFixedNoNegZero(value: unknown, digits = 2): string {
  if (
    typeof digits !== 'number' ||
    !Number.isSafeInteger(digits) ||
    digits < 0 ||
    digits > 100
  ) {
    throw new Error(
      `Invalid digits "${formatUntrustedValue(digits)}" (expected integer in [0, 100]).`,
    );
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'n/a';
  }
  const fixed = value.toFixed(digits);
  return /^-0(?:\.0+)?$/.test(fixed) ? fixed.slice(1) : fixed;
}

const MD_POSIX_HOST_PREFIX =
  '\\/(?:Users|home|tmp|var|private|etc|opt|srv|usr|mnt|media|Volumes|root|workspace|workspaces|runner|github|builds|app|data|proc|sys|dev|run)\\/';
const MD_FILE_URL_HOST_PREFIX = `[Ff][Ii][Ll][Ee]:\\/\\/(?:[Ll][Oo][Cc][Aa][Ll][Hh][Oo][Ss][Tt])?(?:\\/[A-Za-z]:[\\\\/]|${MD_POSIX_HOST_PREFIX})`;
const MD_DOUBLE_QUOTED_HOST_PATH_RE = new RegExp(
  `"(?:${MD_FILE_URL_HOST_PREFIX}|[A-Za-z]:[\\\\/]|\\\\\\\\|\\/\\/[.?]\\/|${MD_POSIX_HOST_PREFIX})[^"\\r\\n]+"`,
  'g',
);
const MD_SINGLE_QUOTED_HOST_PATH_RE = new RegExp(
  `'(?:${MD_FILE_URL_HOST_PREFIX}|[A-Za-z]:[\\\\/]|\\\\\\\\|\\/\\/[.?]\\/|${MD_POSIX_HOST_PREFIX})[^'\\r\\n]+'`,
  'g',
);
const MD_FILE_URL_HOST_PATH_RE = new RegExp(
  `${MD_FILE_URL_HOST_PREFIX}[^\\s"'\`),;:]+`,
  'g',
);
const MD_UNQUOTED_WIN_DRIVE_RE = /(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s"'`),;:]+/g;
const MD_UNQUOTED_WIN_UNC_OR_DEV_RE = /(?<!:)(?:\\\\|\/\/[.?]\/)[^\s"'`),;:]+/g;
const MD_UNQUOTED_POSIX_HOST_RE = new RegExp(
  `(?<![A-Za-z0-9_.:/\\\\])${MD_POSIX_HOST_PREFIX}[^\\s"'\`),;:]+`,
  'g',
);

export function createMarkdownHostPathRedactor(
  exactTargets: readonly { readonly path: string | null; readonly token: string }[],
  caseInsensitivePlatform: boolean,
): (raw: string) => string {
  if (typeof caseInsensitivePlatform !== 'boolean') {
    throw new Error(
      `Invalid caseInsensitivePlatform "${formatUntrustedValue(caseInsensitivePlatform)}" (expected boolean).`,
    );
  }
  const rawTargets = safeReadDenseArray(exactTargets, 'exactTargets');
  const candidates: Array<{ readonly needle: string; readonly token: string }> = [];
  const seenNeedles = new Set<string>();
  const addVariant = (needle: string, token: string): void => {
    if (needle.length === 0 || seenNeedles.has(needle)) {
      return;
    }
    seenNeedles.add(needle);
    candidates.push({ needle, token });
  };
  for (let i = 0; i < rawTargets.length; i += 1) {
    const rawTarget: unknown = rawTargets[i];
    if (!isPlainObject(rawTarget)) {
      throw new Error(
        `Invalid exactTargets[${i}] "${formatUntrustedValue(rawTarget)}" (expected plain object).`,
      );
    }
    const rawPath: unknown = safeReadProp(rawTarget, 'path', `exactTargets[${i}].path`);
    if (rawPath !== null && typeof rawPath !== 'string') {
      throw new Error(
        `Invalid exactTargets[${i}].path "${formatUntrustedValue(rawPath)}" (expected string or null).`,
      );
    }
    const rawToken: unknown = safeReadProp(rawTarget, 'token', `exactTargets[${i}].token`);
    if (typeof rawToken !== 'string') {
      throw new Error(
        `Invalid exactTargets[${i}].token "${formatUntrustedValue(rawToken)}" (expected string).`,
      );
    }
    if (rawPath === null || rawPath.length === 0) {
      continue;
    }
    addVariant(rawPath, rawToken);
    const posix = rawPath.replace(/\\/g, '/');
    if (posix !== rawPath) {
      addVariant(posix, rawToken);
    }
    const win = rawPath.replace(/\//g, '\\');
    if (win !== rawPath && win !== posix) {
      addVariant(win, rawToken);
    }
  }
  candidates.sort((a, b) => b.needle.length - a.needle.length);

  const compiledMatchers: Array<{ readonly regex: RegExp; readonly token: string }> = [];
  for (const { needle, token } of candidates) {
    const caseInsensitive = caseInsensitivePlatform || /^[A-Za-z]:[\\/]/.test(needle);
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    compiledMatchers.push({
      regex: new RegExp(escaped, caseInsensitive ? 'gi' : 'g'),
      token,
    });
  }

  return (raw: string): string => {
    if (typeof raw !== 'string') {
      throw new Error(
        `Invalid markdown redaction input "${formatUntrustedValue(raw)}" (expected string).`,
      );
    }
    let out = raw;
    for (let i = 0; i < compiledMatchers.length; i += 1) {
      const matcher = compiledMatchers[i]!;
      out = out.replace(matcher.regex, () => matcher.token);
    }
    // Scrub remaining absolute host paths (quoted/unquoted Windows drive, Windows UNC `\\...`,
    // Windows forward-slash device `//?/...` & `//./...`, or known OS-root POSIX paths) without
    // mangling protocol-relative URLs (`//cdn.example/...`), web paths (`"/assets/index.js"`),
    // relative paths (`assets/index.js`), or numeric ratios (`0.05/10.00 kB`).
    out = out.replace(MD_DOUBLE_QUOTED_HOST_PATH_RE, '"<host-path>"');
    out = out.replace(MD_SINGLE_QUOTED_HOST_PATH_RE, "'<host-path>'");
    out = out.replace(MD_FILE_URL_HOST_PATH_RE, 'file:///<host-path>');
    out = out.replace(MD_UNQUOTED_WIN_DRIVE_RE, '<host-path>');
    out = out.replace(MD_UNQUOTED_WIN_UNC_OR_DEV_RE, '<host-path>');
    out = out.replace(MD_UNQUOTED_POSIX_HOST_RE, '<host-path>');
    return out;
  };
}

export function redactHostPathsForMarkdown(
  raw: string,
  exactTargets: readonly { readonly path: string | null; readonly token: string }[],
  caseInsensitivePlatform: boolean,
): string {
  return createMarkdownHostPathRedactor(exactTargets, caseInsensitivePlatform)(raw);
}

export function validateCliArgv(argv: unknown): readonly string[] {
  const entries = safeReadDenseArray(argv, 'CLI arguments', MAX_SAFE_CLI_ARGV_LENGTH);
  const validatedArgv: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const item: unknown = entries[i];
    if (typeof item !== 'string') {
      throw new Error(
        `Invalid CLI argument at index ${i} "${formatUntrustedValue(item)}" (expected string).`,
      );
    }
    validatedArgv.push(item);
  }
  return validatedArgv;
}

export function wantsJsonFlagFromRawArgs(
  rawArgs: readonly string[],
  valueTakingFlags: ReadonlySet<string>,
): boolean {
  if (!isSafeArray(rawArgs)) {
    return false;
  }
  const isRealSet = utilTypes.isSet(valueTakingFlags);
  const hasValueFlag = isRealSet
    ? (flag: string): boolean => {
        try {
          return valueTakingFlags.has(flag);
        } catch {
          return false;
        }
      }
    : (): boolean => false;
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
      if (arg === '--json') {
        return true;
      }
      if (hasValueFlag(arg)) {
        i += 1;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function assertOptionalAbortSignal(
  signal: unknown,
  label = 'signal',
): AbortSignal | undefined {
  if (signal === undefined) {
    return undefined;
  }
  const sigObj =
    typeof signal === 'object' && signal !== null
      ? (signal as Readonly<Record<string, unknown>>)
      : null;
  if (sigObj === null) {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(signal)}" (expected AbortSignal).`);
  }
  let aborted: unknown;
  let addEventListener: unknown;
  let removeEventListener: unknown;
  try {
    aborted = sigObj['aborted'];
    addEventListener = sigObj['addEventListener'];
    removeEventListener = sigObj['removeEventListener'];
  } catch {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(signal)}" (expected AbortSignal).`);
  }
  if (
    typeof aborted !== 'boolean' ||
    typeof addEventListener !== 'function' ||
    typeof removeEventListener !== 'function'
  ) {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(signal)}" (expected AbortSignal).`);
  }
  return signal as AbortSignal;
}

export function readRegularFileSafeBounded(params: SafeBoundedReadOptions): SafeBoundedReadResult {
  const rawParams: unknown = params;
  if (!isPlainObject(rawParams)) {
    return {
      ok: false,
      error: `Invalid bounded read options "${formatUntrustedValue(rawParams)}" (expected plain object).`,
    };
  }
  let filePath: unknown;
  let maxBytes: unknown;
  let label: unknown;
  let rawMinBytes: unknown;
  try {
    filePath = params.filePath;
    maxBytes = params.maxBytes;
    label = params.label;
    rawMinBytes = params.minBytes;
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    return {
      ok: false,
      error: `Invalid bounded read options: failed reading option property (${msg}).`,
    };
  }
  const minBytes: unknown = rawMinBytes !== undefined ? rawMinBytes : 0;
  if (typeof label !== 'string' || label.length === 0) {
    return { ok: false, error: 'Invalid bounded read label (expected non-empty string).' };
  }
  if (typeof filePath !== 'string' || filePath.trim().length === 0 || CONTROL_CHARS_RE.test(filePath)) {
    return {
      ok: false,
      error: `Invalid path for ${label}: "${formatUntrustedValue(filePath)}".`,
    };
  }
  if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    return {
      ok: false,
      error: `Invalid maxBytes "${formatUntrustedValue(maxBytes)}" for ${label} (expected non-negative safe integer).`,
    };
  }
  if (typeof minBytes !== 'number' || !Number.isSafeInteger(minBytes) || minBytes < 0 || minBytes > maxBytes) {
    return {
      ok: false,
      error: `Invalid minBytes "${formatUntrustedValue(minBytes)}" for ${label} (expected integer in 0..${maxBytes}).`,
    };
  }

  let isSymlink: boolean;
  let isRegularFile: boolean;
  let preSizeBigInt: bigint;
  let preDev: bigint;
  let preIno: bigint;
  let rawExpectedStat: unknown;
  try {
    rawExpectedStat = params.expectedStat;
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    return {
      ok: false,
      error: `Invalid expectedStat for ${label}: ${msg}`,
    };
  }
  if (rawExpectedStat !== undefined) {
    const statObj =
      typeof rawExpectedStat === 'object' && rawExpectedStat !== null
        ? (rawExpectedStat as Readonly<Record<string, unknown>>)
        : null;
    let validShape = false;
    let capturedIsSymlinkFn: (() => boolean) | null = null;
    let capturedIsFileFn: (() => boolean) | null = null;
    let capturedSize = 0n;
    let capturedDev = 0n;
    let capturedIno = 0n;
    if (statObj !== null) {
      try {
        const isSymlinkFn = statObj['isSymbolicLink'];
        const isFileFn = statObj['isFile'];
        const sizeVal = statObj['size'];
        const devVal = statObj['dev'];
        const inoVal = statObj['ino'];
        if (
          typeof isSymlinkFn === 'function' &&
          typeof isFileFn === 'function' &&
          typeof sizeVal === 'bigint' &&
          typeof devVal === 'bigint' &&
          typeof inoVal === 'bigint'
        ) {
          validShape = true;
          capturedIsSymlinkFn = isSymlinkFn as () => boolean;
          capturedIsFileFn = isFileFn as () => boolean;
          capturedSize = sizeVal;
          capturedDev = devVal;
          capturedIno = inoVal;
        }
      } catch {
        validShape = false;
      }
    }
    if (!validShape || capturedIsSymlinkFn === null || capturedIsFileFn === null) {
      return {
        ok: false,
        error: `Invalid expectedStat "${formatUntrustedValue(rawExpectedStat)}" for ${label} (expected fs.BigIntStats).`,
      };
    }
    const preStat = rawExpectedStat as fs.BigIntStats;
    try {
      isSymlink = Boolean(capturedIsSymlinkFn.call(preStat));
      isRegularFile = Boolean(capturedIsFileFn.call(preStat));
    } catch (err: unknown) {
      const msg = formatUnknownError(err);
      return {
        ok: false,
        error: `Invalid expectedStat for ${label}: ${msg}`,
      };
    }
    preSizeBigInt = capturedSize;
    preDev = capturedDev;
    preIno = capturedIno;
  } else {
    let preStat: fs.BigIntStats;
    try {
      preStat = fs.lstatSync(filePath, { bigint: true });
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      const msg = formatUnknownError(err);
      return {
        ok: false,
        error: `Failed to inspect ${label}: ${msg}`,
        ...(typeof code === 'string' ? { code } : {}),
      };
    }
    isSymlink = preStat.isSymbolicLink();
    isRegularFile = preStat.isFile();
    preSizeBigInt = preStat.size;
    preDev = preStat.dev;
    preIno = preStat.ino;
  }

  if (isSymlink || !isRegularFile) {
    return {
      ok: false,
      error: `${label} must be a regular file (symlinks are forbidden).`,
    };
  }
  const preSize = Number(preSizeBigInt);
  if (!Number.isSafeInteger(preSize) || preSize < minBytes || preSize > maxBytes) {
    return {
      ok: false,
      error: `${label} size ${preSizeBigInt.toString()} B is outside allowed bounds (${minBytes}..${maxBytes} B).`,
    };
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, OPEN_READONLY_NOFOLLOW);
    const fdStat = fs.fstatSync(fd, { bigint: true });
    if (!fdStat.isFile()) {
      return {
        ok: false,
        error: `${label} is no longer a regular file.`,
      };
    }
    if (
      preIno !== 0n &&
      fdStat.ino !== 0n &&
      (fdStat.dev !== preDev || fdStat.ino !== preIno)
    ) {
      return {
        ok: false,
        error: `${label} was replaced on disk between inspection and open.`,
      };
    }
    const fdSize = Number(fdStat.size);
    if (!Number.isSafeInteger(fdSize) || fdSize < minBytes || fdSize > maxBytes) {
      return {
        ok: false,
        error: `${label} size ${fdStat.size.toString()} B is outside allowed bounds (${minBytes}..${maxBytes} B).`,
      };
    }
    if (fdSize === 0) {
      const probeBuf = Buffer.allocUnsafe(1);
      const probeRead = fs.readSync(fd, probeBuf, 0, 1, 0);
      if (probeRead > 0) {
        if (probeRead > maxBytes) {
          return {
            ok: false,
            error: `${label} grew past safety size cap (${maxBytes} B) during read.`,
          };
        }
        return {
          ok: false,
          error: `${label} size changed during read (expected 0 B, read ${probeRead} B).`,
        };
      }
      return {
        ok: true,
        buffer: Buffer.alloc(0),
        stat: fdStat,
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
        error: `${label} grew past safety size cap (${maxBytes} B) during read.`,
      };
    }
    if (totalRead !== fdSize) {
      return {
        ok: false,
        error: `${label} size changed during read (expected ${fdSize} B, read ${totalRead} B).`,
      };
    }
    return {
      ok: true,
      buffer: readBuf.subarray(0, totalRead),
      stat: fdStat,
    };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    const msg = formatUnknownError(err);
    return {
      ok: false,
      error: `Failed to read ${label}: ${msg}`,
      ...(typeof code === 'string' ? { code } : {}),
    };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors after read/failure.
      }
    }
  }
}

const PROTECTED_REPO_ENTRIES: ReadonlySet<string> = new Set([
  'src',
  'tests',
  'tools',
  'docs',
  'node_modules',
  '.git',
  'package.json',
  'package-lock.json',
  'index.html',
  'vite.config.ts',
  'vitest.config.ts',
  'tsconfig.json',
]);

export interface BuildCliOptions {
  readonly outDir: string;
  readonly verifyReproducible: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

export type ArtifactKind = 'html' | 'js' | 'css' | 'manifest' | 'license' | 'other';

export interface ArtifactFileEntry {
  readonly path: string;
  readonly kind: ArtifactKind;
  readonly rawBytes: number;
  readonly decimalKb: number;
  readonly gzipBytes: number;
  readonly gzipDecimalKb: number;
  readonly sha256: string;
}

export interface BuildManifestTotals {
  readonly fileCount: number;
  readonly rawBytes: number;
  readonly decimalKb: number;
  readonly gzipBytes: number;
  readonly gzipDecimalKb: number;
  readonly jsRawBytes: number;
  readonly jsGzipBytes: number;
  readonly cssRawBytes: number;
  readonly cssGzipBytes: number;
  readonly htmlRawBytes: number;
  readonly htmlGzipBytes: number;
}

export interface BuildManifest {
  readonly schemaVersion: 1;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly base: string;
  readonly phaserVersion: string;
  readonly viteVersion: string;
  readonly entry: {
    readonly html: 'index.html';
    readonly scripts: readonly string[];
    readonly stylesheets: readonly string[];
  };
  readonly totals: BuildManifestTotals;
  readonly files: readonly ArtifactFileEntry[];
  readonly aggregateSha256: string;
}

export interface BuildVerificationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly scripts: readonly string[];
  readonly stylesheets: readonly string[];
}

export interface ChunkSizeBudget {
  readonly maxRawBytes: number;
  readonly maxGzipBytes: number;
}

export interface ReleaseBudgetConfig {
  readonly maxTotalJsRawBytes: number;
  readonly maxTotalJsGzipBytes: number;
  readonly maxTotalCssRawBytes: number;
  readonly maxTotalCssGzipBytes: number;
  readonly maxUnknownJsChunkRawBytes: number;
  readonly maxUnknownJsChunkGzipBytes: number;
  readonly requiredChunks: readonly string[];
  readonly chunkBudgets: Readonly<Record<string, ChunkSizeBudget>>;
}

export interface BuildBudgetViolation {
  readonly scope: 'chunk' | 'total-js' | 'total-css' | 'required-chunk';
  readonly target: string;
  readonly metric: 'rawBytes' | 'gzipBytes' | 'presence';
  readonly actual: number;
  readonly limit: number;
  readonly message: string;
}

export interface BuildBudgetEvaluation {
  readonly ok: boolean;
  readonly evaluatedChunkCount: number;
  readonly violations: readonly BuildBudgetViolation[];
}

export const DEFAULT_RELEASE_BUDGETS: ReleaseBudgetConfig = {
  maxTotalJsRawBytes: 3_100_000,
  maxTotalJsGzipBytes: 820_000,
  maxTotalCssRawBytes: 240_000,
  maxTotalCssGzipBytes: 35_000,
  maxUnknownJsChunkRawBytes: 300_000,
  maxUnknownJsChunkGzipBytes: 90_000,
  requiredChunks: [
    'index',
    'vendor-phaser',
    'data-codex',
    'sim-core',
    'save-meta',
    'audio-synth',
    'render-world',
    'render-fx',
    'ui-adapters',
    'ui-hud',
    'scenes-explore',
  ],
  chunkBudgets: {
    index: { maxRawBytes: 25_000, maxGzipBytes: 10_000 },
    'rolldown-runtime': { maxRawBytes: 15_000, maxGzipBytes: 6_000 },
    'vendor-phaser': { maxRawBytes: 420_000, maxGzipBytes: 120_000 },
    'data-codex': { maxRawBytes: 460_000, maxGzipBytes: 115_000 },
    'sim-core': { maxRawBytes: 460_000, maxGzipBytes: 130_000 },
    'save-meta': { maxRawBytes: 230_000, maxGzipBytes: 65_000 },
    'audio-synth': { maxRawBytes: 120_000, maxGzipBytes: 35_000 },
    'render-world': { maxRawBytes: 300_000, maxGzipBytes: 80_000 },
    'render-fx': { maxRawBytes: 380_000, maxGzipBytes: 105_000 },
    'ui-adapters': { maxRawBytes: 350_000, maxGzipBytes: 105_000 },
    'ui-hud': { maxRawBytes: 350_000, maxGzipBytes: 105_000 },
    'scenes-explore': { maxRawBytes: 400_000, maxGzipBytes: 105_000 },
  },
};

export interface ReleaseBuildPassResult {
  readonly durationMs: number;
  readonly manifest: BuildManifest;
  readonly manifestSha256: string;
  readonly budgets?: BuildBudgetEvaluation;
}

export interface ReleaseBuildReport {
  readonly ok: boolean;
  readonly outDir: string;
  readonly reproducibleVerified: boolean;
  readonly reproducible: boolean | null;
  readonly pass1: ReleaseBuildPassResult;
  readonly pass2: ReleaseBuildPassResult | null;
  readonly diffSummary: readonly string[];
  readonly budgets?: BuildBudgetEvaluation;
}

interface PackageJsonShape {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly dependencies?: unknown;
}

interface VitePackageJsonShape {
  readonly version?: unknown;
}

interface ReleasePackageMetadata {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly phaserVersion: string;
  readonly viteVersion: string;
}

export interface HtmlAttributeEntry {
  readonly name: string;
  readonly value: string;
}

export interface HtmlStartTag {
  readonly tagName: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly attrEntries: readonly HtmlAttributeEntry[];
  readonly rawText?: string;
}

type ViteRuntimeModule = typeof import('vite');

interface PreparedBuildContext {
  readonly viteBuild: ViteRuntimeModule['build'];
  readonly configFile: string;
  readonly loadedUserConfig: UserConfig;
  readonly hasCustomPlugins: boolean;
  readonly configuredBase: string;
  readonly metadata: ReleasePackageMetadata;
}

export function createRetryableSingletonLoader<T>(loader: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null;
  return (): Promise<T> => {
    if (cached === null) {
      cached = Promise.resolve()
        .then(loader)
        .catch((err: unknown) => {
          cached = null;
          throw err;
        });
    }
    return cached;
  };
}

const loadViteModule = createRetryableSingletonLoader<ViteRuntimeModule>(() => import('vite'));

export function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function bytesToDecimalKb(bytes: number): number {
  return Math.round((bytes / 1000) * 100) / 100;
}

export function classifyArtifactKind(relativePosixPath: string): ArtifactKind {
  const lower = relativePosixPath.toLowerCase();
  if (lower === 'index.html' || lower.endsWith('.html')) {
    return 'html';
  }
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'js';
  }
  if (lower.endsWith('.css')) {
    return 'css';
  }
  if (lower === '.vite/manifest.json' || lower.endsWith('/manifest.json') || lower === 'manifest.json') {
    return 'manifest';
  }
  if (lower === '.vite/license.md' || lower.endsWith('/license.md') || lower === 'license.md') {
    return 'license';
  }
  return 'other';
}

function sha256Hex(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function toPosixRelative(fromDir: string, targetPath: string): string {
  return path.relative(fromDir, targetPath).split(path.sep).join('/');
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

let cachedTrustedAncestorRoots: readonly string[] | null = null;

function getTrustedAncestorRoots(): readonly string[] {
  if (cachedTrustedAncestorRoots !== null) {
    return cachedTrustedAncestorRoots;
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
  cachedTrustedAncestorRoots = out;
  return out;
}

export type SymlinkAncestorCheckResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'symlink'; readonly ancestor: string }
  | { readonly kind: 'error'; readonly ancestor: string; readonly message: string };

export function findForbiddenSymlinkAncestor(targetPath: string): SymlinkAncestorCheckResult {
  const rawTarget: unknown = targetPath;
  if (
    typeof rawTarget !== 'string' ||
    rawTarget.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawTarget)
  ) {
    const formatted = formatUntrustedValue(rawTarget);
    return {
      kind: 'error',
      ancestor: formatted,
      message: `Invalid targetPath "${formatted}" (expected non-empty path string without NUL or ASCII control characters).`,
    };
  }
  const resolvedTarget = path.resolve(rawTarget);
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
      const msg = formatUnknownError(err);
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

function resolveStrictRealpath(targetPath: string): string {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return fs.realpathSync(targetPath);
  }
}

function resolveCanonicalThroughExistingAncestor(
  inputPath: string,
  label: string = 'outDir',
): string {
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
          `Refusing unsafe ${label} "${inputPath}": path traverses through an ancestor that is not a directory.`,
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
      } catch {
        if (ancestorStat.isSymbolicLink()) {
          throw new Error(
            `Refusing unsafe ${label} "${inputPath}": unresolvable symbolic link ancestor "${cursor}".`,
          );
        }
        throw new Error(
          `Refusing unsafe ${label} "${inputPath}": unable to resolve canonical path for ancestor "${cursor}".`,
        );
      }

      if (missingSegments.length > 0) {
        let realStat: fs.Stats;
        try {
          realStat = fs.statSync(realAncestor);
        } catch {
          throw new Error(
            `Refusing unsafe ${label} "${inputPath}": unable to inspect resolved ancestor "${cursor}".`,
          );
        }
        if (!realStat.isDirectory()) {
          throw new Error(
            `Refusing unsafe ${label} "${inputPath}": existing ancestor "${cursor}" is not a directory.`,
          );
        }
      }

      if (missingSegments.length === 0) {
        return realAncestor;
      }
      return path.join(realAncestor, ...missingSegments.reverse());
    }

    const parent = path.dirname(cursor);
    if (pathsEqual(parent, cursor)) {
      return resolved;
    }
    missingSegments.push(path.basename(cursor));
    cursor = parent;
  }
}

function tryResolveCanonicalThroughExistingAncestor(inputPath: string): string {
  try {
    return resolveCanonicalThroughExistingAncestor(inputPath, 'path');
  } catch {
    return safeRealpath(inputPath);
  }
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeLeadingDotSlash(ref: string): string {
  let out = ref;
  while (out.startsWith('./')) {
    out = out.slice(2);
  }
  return out;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function toAsciiLowerCode(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code;
}

function toAsciiLower(value: string): string {
  let out = '';
  let changed = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      if (!changed) {
        out = value.slice(0, i);
        changed = true;
      }
      out += String.fromCharCode(code + 32);
    } else if (changed) {
      out += value[i] ?? '';
    }
  }
  return changed ? out : value;
}

function matchesAsciiLowerAt(html: string, startIndex: number, lowerAsciiNeedle: string): boolean {
  const needleLen = lowerAsciiNeedle.length;
  if (startIndex + needleLen > html.length) {
    return false;
  }
  for (let j = 0; j < needleLen; j += 1) {
    if (toAsciiLowerCode(html.charCodeAt(startIndex + j)) !== lowerAsciiNeedle.charCodeAt(j)) {
      return false;
    }
  }
  return true;
}

function isTagNameTerminator(code: number): boolean {
  return isAsciiWhitespace(code) || code === 62 || code === 47;
}

interface ScanEndResult {
  readonly endIndex: number;
  readonly closed: boolean;
}

export interface HtmlScanResult {
  readonly tags: readonly HtmlStartTag[];
  readonly syntaxErrors: readonly string[];
}

function skipTagAttributes(html: string, startIndex: number): ScanEndResult {
  const len = html.length;
  let cursor = startIndex;
  let closed = false;

  while (cursor < len) {
    while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    if (cursor >= len) {
      break;
    }

    const ch = html.charCodeAt(cursor);
    if (ch === 62) {
      // '>'
      closed = true;
      cursor += 1;
      break;
    }
    if (ch === 47) {
      // '/'
      cursor += 1;
      if (cursor < len && html.charCodeAt(cursor) === 62) {
        closed = true;
        cursor += 1;
        break;
      }
      continue;
    }

    // Consume first char unconditionally (HTML5 §13.2.5.32: unexpected '=' starts attr name).
    cursor += 1;
    while (cursor < len) {
      const c = html.charCodeAt(cursor);
      if (isAsciiWhitespace(c) || c === 61 || c === 62 || c === 47) {
        break;
      }
      cursor += 1;
    }

    while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) {
      cursor += 1;
    }

    if (cursor < len && html.charCodeAt(cursor) === 61) {
      cursor += 1;
      while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor < len) {
        const quote = html.charCodeAt(cursor);
        if (quote === 34 || quote === 39) {
          cursor += 1;
          while (cursor < len && html.charCodeAt(cursor) !== quote) {
            cursor += 1;
          }
          if (cursor < len && html.charCodeAt(cursor) === quote) {
            cursor += 1;
          }
        } else {
          while (
            cursor < len &&
            !isAsciiWhitespace(html.charCodeAt(cursor)) &&
            html.charCodeAt(cursor) !== 62
          ) {
            cursor += 1;
          }
        }
      }
    }
  }

  return { endIndex: cursor, closed };
}

function findHtmlCommentEnd(html: string, startIndex: number): ScanEndResult {
  const len = html.length;
  // Abrupt-closing empty HTML5 comments: <!--> and <!--->
  if (startIndex + 4 < len && html.charCodeAt(startIndex + 4) === 62) {
    return { endIndex: startIndex + 5, closed: true };
  }
  if (
    startIndex + 5 < len &&
    html.charCodeAt(startIndex + 4) === 45 &&
    html.charCodeAt(startIndex + 5) === 62
  ) {
    return { endIndex: startIndex + 6, closed: true };
  }

  let pos = startIndex + 4;
  while (pos < len) {
    const dashIdx = html.indexOf('--', pos);
    if (dashIdx === -1) {
      return { endIndex: len, closed: false };
    }
    let afterDashes = dashIdx + 2;
    while (afterDashes < len && html.charCodeAt(afterDashes) === 45) {
      afterDashes += 1;
    }
    if (afterDashes < len && html.charCodeAt(afterDashes) === 62) {
      return { endIndex: afterDashes + 1, closed: true };
    }
    if (
      afterDashes + 1 < len &&
      html.charCodeAt(afterDashes) === 33 &&
      html.charCodeAt(afterDashes + 1) === 62
    ) {
      return { endIndex: afterDashes + 2, closed: true };
    }
    pos = afterDashes;
  }

  return { endIndex: len, closed: false };
}

interface RawTextScanEndResult {
  readonly contentEnd: number;
  readonly endIndex: number;
  readonly closed: boolean;
}

function findRawTextCloseEnd(html: string, startIndex: number, tagName: string): RawTextScanEndResult {
  const len = html.length;
  const tagLen = tagName.length;
  let searchFrom = startIndex;

  while (searchFrom < len) {
    const idx = html.indexOf('</', searchFrom);
    if (idx === -1) {
      return { contentEnd: len, endIndex: len, closed: false };
    }
    const nameStart = idx + 2;
    const afterName = nameStart + tagLen;
    if (afterName > len) {
      return { contentEnd: len, endIndex: len, closed: false };
    }

    if (matchesAsciiLowerAt(html, nameStart, tagName)) {
      if (afterName === len) {
        return { contentEnd: idx, endIndex: len, closed: false };
      }
      if (isTagNameTerminator(html.charCodeAt(afterName))) {
        const closeRes = skipTagAttributes(html, afterName);
        return { contentEnd: idx, endIndex: closeRes.endIndex, closed: closeRes.closed };
      }
      searchFrom = afterName;
    } else {
      searchFrom = nameStart;
    }
  }

  return { contentEnd: len, endIndex: len, closed: false };
}

function findScriptCloseEnd(html: string, startIndex: number): ScanEndResult {
  // WHATWG HTML5 §13.2.5.4 & §13.2.5.17–31:
  // mode 0 = script data, mode 1 = script data escaped, mode 2 = script data double escaped.
  const len = html.length;
  let mode: 0 | 1 | 2 = 0;
  let pos = startIndex;

  while (pos < len) {
    const ch = html.charCodeAt(pos);

    if (mode === 0) {
      const nextLt = html.indexOf('<', pos);
      if (nextLt === -1) {
        return { endIndex: len, closed: false };
      }
      pos = nextLt;

      if (html.startsWith('<!--', pos)) {
        // HTML5 §13.2.5.19–23: '<!--' enters escaped dash-dash; trailing '-' stays; '>' returns to mode 0.
        let after = pos + 4;
        while (after < len && html.charCodeAt(after) === 45) {
          after += 1;
        }
        if (after < len && html.charCodeAt(after) === 62) {
          pos = after + 1;
        } else {
          mode = 1;
          pos = after;
        }
        continue;
      }

      if (pos + 8 <= len && html.charCodeAt(pos + 1) === 47 && matchesAsciiLowerAt(html, pos + 2, 'script')) {
        const afterName = pos + 8;
        if (afterName === len) {
          return { endIndex: len, closed: false };
        }
        if (isTagNameTerminator(html.charCodeAt(afterName))) {
          return skipTagAttributes(html, afterName);
        }
      }

      pos += 1;
      continue;
    }

    if (ch === 45) {
      // '-' in escaped / double-escaped state: two or more '-' followed by '>' exits to mode 0.
      if (pos + 1 < len && html.charCodeAt(pos + 1) === 45) {
        let after = pos + 2;
        while (after < len && html.charCodeAt(after) === 45) {
          after += 1;
        }
        if (after < len && html.charCodeAt(after) === 62) {
          mode = 0;
          pos = after + 1;
        } else {
          pos = after;
        }
        continue;
      }
      pos += 1;
      continue;
    }

    if (ch === 60) {
      // '<'
      if (pos + 8 <= len && html.charCodeAt(pos + 1) === 47 && matchesAsciiLowerAt(html, pos + 2, 'script')) {
        const afterName = pos + 8;
        if (afterName === len) {
          return { endIndex: len, closed: false };
        }
        if (isTagNameTerminator(html.charCodeAt(afterName))) {
          if (mode === 1) {
            return skipTagAttributes(html, afterName);
          }
          // mode === 2: exits double-escaped back to escaped without closing <script>.
          mode = 1;
          pos = afterName;
          continue;
        }
      } else if (mode === 1 && pos + 7 <= len && matchesAsciiLowerAt(html, pos + 1, 'script')) {
        const afterName = pos + 7;
        if (afterName < len && isTagNameTerminator(html.charCodeAt(afterName))) {
          mode = 2;
          pos = afterName;
          continue;
        }
      }
      pos += 1;
      continue;
    }

    pos += 1;
  }

  return { endIndex: len, closed: false };
}

// Tags that enter RCDATA/RAWTEXT mode in pure HTML outside forbidden insertion modes.
const RAW_TEXT_HTML_TAGS = new Set<string>([
  'style',
  'title',
  'textarea',
  'iframe',
  'xmp',
  'noembed',
  'noframes',
  'noscript',
]);

// Fail-closed release entry shell policy: reject foreign namespaces, HTML5 insertion-mode-altering
// containers, alternate raw-text elements, and URL-hijacking / legacy plugin elements that Vite's
// Canvas2D release entry shell never legitimately emits.
export const FORBIDDEN_RELEASE_HTML_TAGS = new Set<string>([
  'svg',
  'math',
  'select',
  'frameset',
  'frame',
  'template',
  'textarea',
  'iframe',
  'xmp',
  'noembed',
  'noframes',
  'noscript',
  'plaintext',
  'base',
  'object',
  'embed',
  'applet',
  'portal',
]);

export function scanHtmlStartTags(html: string): HtmlScanResult {
  const tags: HtmlStartTag[] = [];
  const syntaxErrors: string[] = [];
  const seenSyntaxErrors = new Set<string>();
  const addSyntaxError = (message: string): void => {
    if (!seenSyntaxErrors.has(message)) {
      seenSyntaxErrors.add(message);
      syntaxErrors.push(message);
    }
  };

  const len = html.length;
  let i = 0;

  while (i < len) {
    if (html.charCodeAt(i) !== 60) {
      // Not '<'
      i += 1;
      continue;
    }

    // HTML5 comment: <!-- ... -->, abrupt-closing <!--> / <!--->, and --!> closer (strictly O(N))
    if (html.startsWith('<!--', i)) {
      const commentRes = findHtmlCommentEnd(html, i);
      if (!commentRes.closed) {
        addSyntaxError('index.html contains an unclosed HTML comment.');
      }
      i = commentRes.endIndex;
      continue;
    }

    // CDATA sections are forbidden in the release HTML entry shell (foreign namespaces are rejected).
    // Advance as HTML5 §13.2.5.41 bogus comment (to next '>') so trailing tags are still audited.
    if (html.startsWith('<![CDATA[', i)) {
      addSyntaxError('index.html must not contain forbidden "<![CDATA[" section.');
      const endBogus = html.indexOf('>', i + 2);
      if (endBogus === -1) {
        addSyntaxError('index.html contains an unclosed markup declaration.');
        i = len;
      } else {
        i = endBogus + 1;
      }
      continue;
    }

    // Declaration / bogus comment / processing instruction: <! ... > or <? ... >
    if (i + 1 < len && (html.charCodeAt(i + 1) === 33 || html.charCodeAt(i + 1) === 63)) {
      const endDecl = html.indexOf('>', i + 2);
      if (endDecl === -1) {
        addSyntaxError('index.html contains an unclosed markup declaration.');
        i = len;
      } else {
        i = endDecl + 1;
      }
      continue;
    }

    // Closing tag: </ ... > (O(1) tag-skip, quote-aware for real ASCII end tags; bogus comment otherwise)
    if (i + 1 < len && html.charCodeAt(i + 1) === 47) {
      if (i + 2 >= len) {
        addSyntaxError('index.html contains an unclosed closing tag.');
        i = len;
        continue;
      }
      const nextAfterSlash = html.charCodeAt(i + 2);
      if (nextAfterSlash === 62) {
        i += 3;
        continue;
      }
      if (!isAsciiLetter(nextAfterSlash)) {
        const endBogus = html.indexOf('>', i + 2);
        if (endBogus === -1) {
          addSyntaxError('index.html contains an unclosed closing tag.');
          i = len;
        } else {
          i = endBogus + 1;
        }
        continue;
      }
      let closeCursor = i + 2;
      while (closeCursor < len && !isTagNameTerminator(html.charCodeAt(closeCursor))) {
        closeCursor += 1;
      }
      const closeRes = skipTagAttributes(html, closeCursor);
      if (!closeRes.closed) {
        addSyntaxError('index.html contains an unclosed closing tag.');
      }
      i = closeRes.endIndex;
      continue;
    }

    // Start tag must begin with ASCII letter
    if (i + 1 >= len || !isAsciiLetter(html.charCodeAt(i + 1))) {
      i += 1;
      continue;
    }

    // HTML5 §13.2.5.8: tag name continues until ASCII whitespace, '/', '>', or EOF.
    let cursor = i + 1;
    while (cursor < len && !isTagNameTerminator(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    const tagName = toAsciiLower(html.slice(i + 1, cursor));

    const attrs = new Map<string, string>();
    const attrEntries: HtmlAttributeEntry[] = [];
    let tagClosed = false;

    while (cursor < len) {
      while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor >= len) {
        break;
      }

      const ch = html.charCodeAt(cursor);
      if (ch === 62) {
        // '>'
        tagClosed = true;
        cursor += 1;
        break;
      }
      if (ch === 47) {
        // '/'
        cursor += 1;
        if (cursor < len && html.charCodeAt(cursor) === 62) {
          tagClosed = true;
          cursor += 1;
          break;
        }
        continue;
      }

      // HTML5 §13.2.5.32: consume first character unconditionally so unexpected '=' begins attr name.
      const nameStart = cursor;
      cursor += 1;
      while (cursor < len) {
        const c = html.charCodeAt(cursor);
        if (
          isAsciiWhitespace(c) ||
          c === 61 || // '='
          c === 62 || // '>'
          c === 47 // '/'
        ) {
          break;
        }
        cursor += 1;
      }

      const attrName = toAsciiLower(html.slice(nameStart, cursor));
      while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) {
        cursor += 1;
      }

      let attrValue = '';
      if (cursor < len && html.charCodeAt(cursor) === 61) {
        cursor += 1;
        while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) {
          cursor += 1;
        }
        if (cursor < len) {
          const quote = html.charCodeAt(cursor);
          if (quote === 34 || quote === 39) {
            // '"' or "'"
            cursor += 1;
            const valStart = cursor;
            while (cursor < len && html.charCodeAt(cursor) !== quote) {
              cursor += 1;
            }
            attrValue = html.slice(valStart, cursor);
            if (cursor < len && html.charCodeAt(cursor) === quote) {
              cursor += 1;
            }
          } else {
            const valStart = cursor;
            while (
              cursor < len &&
              !isAsciiWhitespace(html.charCodeAt(cursor)) &&
              html.charCodeAt(cursor) !== 62
            ) {
              cursor += 1;
            }
            attrValue = html.slice(valStart, cursor);
          }
        }
      }

      attrEntries.push({ name: attrName, value: attrValue });
      if (!attrs.has(attrName)) {
        attrs.set(attrName, attrValue);
      }
    }

    if (!tagClosed) {
      addSyntaxError(`index.html contains an unclosed <${tagName}> start tag.`);
    }

    if (tagName === 'script') {
      tags.push({ tagName, attrs, attrEntries });
      const scriptRes = findScriptCloseEnd(html, cursor);
      if (!scriptRes.closed) {
        addSyntaxError('index.html contains an unclosed <script> tag.');
      }
      i = scriptRes.endIndex;
    } else if (RAW_TEXT_HTML_TAGS.has(tagName)) {
      const rawRes = findRawTextCloseEnd(html, cursor, tagName);
      if (!rawRes.closed) {
        addSyntaxError(`index.html contains an unclosed <${tagName}> tag.`);
      }
      tags.push(
        tagName === 'style'
          ? { tagName, attrs, attrEntries, rawText: html.slice(cursor, rawRes.contentEnd) }
          : { tagName, attrs, attrEntries },
      );
      i = rawRes.endIndex;
    } else if (tagName === 'plaintext') {
      tags.push({ tagName, attrs, attrEntries });
      i = len;
    } else {
      tags.push({ tagName, attrs, attrEntries });
      i = cursor;
    }
  }

  return { tags, syntaxErrors };
}

const ALLOWED_W3C_XML_URLS_LIST: readonly string[] = [
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/XML/1998/namespace',
];

const ALLOWED_W3C_XML_URLS: ReadonlySet<string> = new Set(ALLOWED_W3C_XML_URLS_LIST);

const ALLOWED_PHASER_BANNER_URLS: ReadonlySet<string> = new Set([
  'https://phaser.io',
  'https://phaser.io/',
]);

const NAMED_HTML_CHAR_REFS: ReadonlyMap<string, string> = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['colon', ':'],
  ['sol', '/'],
  ['bsol', '\\'],
  ['tab', '\t'],
  ['newline', '\n'],
  ['nbsp', '\u00a0'],
  ['num', '#'],
  ['percnt', '%'],
  ['quest', '?'],
  ['equals', '='],
  ['plus', '+'],
  ['comma', ','],
  ['semi', ';'],
  ['period', '.'],
  ['lpar', '('],
  ['rpar', ')'],
]);

const EXTERNAL_URL_FULL_RE =
  /(?:https?|wss?):\/\/[A-Za-z0-9._~:/?#[\]@!$&()*+,;=%-]+/gi;
const HTML_URL_ATTR_NAMES: ReadonlySet<string> = new Set([
  'src',
  'href',
  'srcset',
  'imagesrcset',
  'poster',
  'action',
  'formaction',
  'data',
  'ping',
  'background',
]);
const META_URL_PARAM_RE = /(?:^|[;,\t\n\f\r ])url\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r ;]+))/gi;
const SVG_DATA_XMLNS_PREFIX_RE =
  /data:image\/svg\+xml[^"'<>\r\n]*xmlns(?:(?::|%3a)[a-z0-9._-]+)?(?:%3d|=)(?:%22|%27)$/i;
const SVG_NESTED_XMLNS_SUFFIX_RE =
  /xmlns(?:(?::|%3a)[a-z0-9._-]+)?(?:%3d|=)(?:%22|%27)$/i;

export function decodeHtmlCharReferences(input: string): string {
  if (!input.includes('&')) {
    return input;
  }
  return input.replace(/&(?:#[xX]([0-9a-fA-F]+);?|#([0-9]+);?|([A-Za-z][A-Za-z0-9]+);)/g, (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      if (Number.isSafeInteger(cp) && cp > 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return match;
    }
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      if (Number.isSafeInteger(cp) && cp > 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return match;
    }
    if (named !== undefined) {
      const lower = toAsciiLower(named);
      const resolved = NAMED_HTML_CHAR_REFS.get(lower);
      if (resolved !== undefined) {
        return resolved;
      }
    }
    return match;
  });
}

function normalizeCandidateExternalUrl(rawUrl: string): string {
  let out = rawUrl;
  while (out.length > 0 && /[.,;)\]}]$/.test(out)) {
    out = out.slice(0, -1);
  }
  return out;
}

function isAllowlistedArtifactUrl(relPosixPath: string, normalizedUrl: string): boolean {
  if (ALLOWED_W3C_XML_URLS.has(normalizedUrl)) {
    return true;
  }
  const lowerUrl = normalizedUrl.toLowerCase();
  if (
    /^assets\/vendor-phaser-[^/]+\.js$/i.test(relPosixPath) &&
    ALLOWED_PHASER_BANNER_URLS.has(lowerUrl)
  ) {
    return true;
  }
  return false;
}

function matchPercentEncodedSvgXmlnsPrefixAt(
  sourceText: string,
  absoluteMatchIndex: number,
  tokenEnd: number,
  insideVerifiedSvgToken: boolean,
  minLookback = 0,
): string | null {
  let matchedW3c: string | null = null;
  for (const w3cUrl of ALLOWED_W3C_XML_URLS_LIST) {
    if (
      absoluteMatchIndex + w3cUrl.length + 3 <= tokenEnd &&
      sourceText.startsWith(w3cUrl, absoluteMatchIndex)
    ) {
      const after = sourceText.slice(
        absoluteMatchIndex + w3cUrl.length,
        absoluteMatchIndex + w3cUrl.length + 3,
      );
      if (/^%(?:22|27|3[ce])$/i.test(after)) {
        matchedW3c = w3cUrl;
        break;
      }
    }
  }
  if (matchedW3c === null) {
    return null;
  }
  const lookbackStart = Math.max(minLookback, absoluteMatchIndex - 2048);
  let tokenStart = absoluteMatchIndex;
  while (tokenStart > lookbackStart) {
    const ch = sourceText.charCodeAt(tokenStart - 1);
    if (ch === 34 || ch === 39 || ch === 10 || ch === 13 || ch === 60 || ch === 62) {
      break;
    }
    tokenStart -= 1;
  }
  const prefixSlice = sourceText.slice(tokenStart, absoluteMatchIndex);
  if (!insideVerifiedSvgToken && SVG_DATA_XMLNS_PREFIX_RE.test(prefixSlice)) {
    return matchedW3c;
  }
  if (insideVerifiedSvgToken && SVG_NESTED_XMLNS_SUFFIX_RE.test(prefixSlice)) {
    return matchedW3c;
  }
  return null;
}

function isAsciiHexDigit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

function consumeCssStringEscape(css: string, backslashIndex: number): number {
  const len = css.length;
  if (backslashIndex + 1 >= len) {
    return len;
  }
  const next = css.charCodeAt(backslashIndex + 1);
  // CSS Syntax Level 3 §4.3.5: escaped CRLF continues the string as a single line break.
  if (next === 13 && backslashIndex + 2 < len && css.charCodeAt(backslashIndex + 2) === 10) {
    return backslashIndex + 3;
  }
  // CSS Syntax Level 3 §4.3.7: 1..6 hex digits consume one optional immediately following whitespace
  // (including LF, CRLF, CR, FF, tab, or space).
  if (isAsciiHexDigit(next)) {
    let end = backslashIndex + 2;
    const maxHexEnd = Math.min(len, backslashIndex + 7);
    while (end < maxHexEnd && isAsciiHexDigit(css.charCodeAt(end))) {
      end += 1;
    }
    if (end < len && isAsciiWhitespace(css.charCodeAt(end))) {
      end += css.charCodeAt(end) === 13 && end + 1 < len && css.charCodeAt(end + 1) === 10 ? 2 : 1;
    }
    return end;
  }
  return backslashIndex + 2;
}

function isValidCssEscapeAt(css: string, pos: number): boolean {
  if (pos + 1 >= css.length || css.charCodeAt(pos) !== 92) {
    return false;
  }
  const next = css.charCodeAt(pos + 1);
  return next !== 10 && next !== 13 && next !== 12;
}

function decodeCssEscapeAt(
  css: string,
  backslashIndex: number,
): { readonly decoded: string; readonly nextIndex: number } {
  const len = css.length;
  if (backslashIndex + 1 >= len) {
    return { decoded: '\ufffd', nextIndex: len };
  }
  const next = css.charCodeAt(backslashIndex + 1);
  if (isAsciiHexDigit(next)) {
    let hexEnd = backslashIndex + 2;
    const maxHexEnd = Math.min(len, backslashIndex + 7);
    while (hexEnd < maxHexEnd && isAsciiHexDigit(css.charCodeAt(hexEnd))) {
      hexEnd += 1;
    }
    const cp = Number.parseInt(css.slice(backslashIndex + 1, hexEnd), 16);
    const decoded =
      Number.isSafeInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
        ? String.fromCodePoint(cp)
        : '\ufffd';
    if (hexEnd < len && isAsciiWhitespace(css.charCodeAt(hexEnd))) {
      hexEnd +=
        css.charCodeAt(hexEnd) === 13 && hexEnd + 1 < len && css.charCodeAt(hexEnd + 1) === 10
          ? 2
          : 1;
    }
    return { decoded, nextIndex: hexEnd };
  }
  return { decoded: css[backslashIndex + 1]!, nextIndex: backslashIndex + 2 };
}

function isCssIdentStartChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code >= 0x80
  );
}

function isCssIdentChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    isCssIdentStartChar(code) ||
    code === 45
  );
}

function wouldStartCssIdent(css: string, pos: number): boolean {
  const len = css.length;
  if (pos >= len) {
    return false;
  }
  const ch = css.charCodeAt(pos);
  if (isCssIdentStartChar(ch)) {
    return true;
  }
  if (ch === 92) {
    return isValidCssEscapeAt(css, pos);
  }
  if (ch === 45 && pos + 1 < len) {
    const next = css.charCodeAt(pos + 1);
    return isCssIdentStartChar(next) || next === 45 || isValidCssEscapeAt(css, pos + 1);
  }
  return false;
}

function consumeCssIdentSequence(
  css: string,
  startIndex: number,
): { readonly value: string; readonly endIndex: number } {
  const len = css.length;
  let i = startIndex;
  let value = '';
  while (i < len) {
    const ch = css.charCodeAt(i);
    if (isCssIdentChar(ch)) {
      value += css[i]!;
      i += 1;
      continue;
    }
    if (ch === 92 && isValidCssEscapeAt(css, i)) {
      const esc = decodeCssEscapeAt(css, i);
      value += esc.decoded;
      i = esc.nextIndex;
      continue;
    }
    break;
  }
  return { value, endIndex: i };
}

function consumeCssStringToken(
  css: string,
  quoteStartIndex: number,
): { readonly value: string; readonly endIndex: number } {
  const len = css.length;
  const quote = css.charCodeAt(quoteStartIndex);
  let i = quoteStartIndex + 1;
  const rawStart = i;
  let rawEnd = i;
  while (i < len) {
    const inner = css.charCodeAt(i);
    if (inner === 92 && i + 1 < len) {
      i = consumeCssStringEscape(css, i);
      rawEnd = i;
      continue;
    }
    if (inner === quote) {
      rawEnd = i;
      i += 1;
      break;
    }
    if (inner === 10 || inner === 13 || inner === 12) {
      // CSS Syntax Level 3 §4.3.5: unescaped LF/CR/FF terminates a bad-string token.
      rawEnd = i;
      i += 1;
      break;
    }
    i += 1;
    rawEnd = i;
  }
  const value = rawEnd > rawStart ? unescapeCssStringValue(css.slice(rawStart, rawEnd)) : '';
  return { value, endIndex: i };
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function wouldStartCssNumber(css: string, pos: number): boolean {
  const len = css.length;
  if (pos >= len) {
    return false;
  }
  const c0 = css.charCodeAt(pos);
  if (isAsciiDigit(c0)) {
    return true;
  }
  if (c0 === 46) {
    return pos + 1 < len && isAsciiDigit(css.charCodeAt(pos + 1));
  }
  if (c0 === 43 || c0 === 45) {
    if (pos + 1 >= len) {
      return false;
    }
    const c1 = css.charCodeAt(pos + 1);
    return isAsciiDigit(c1) || (c1 === 46 && pos + 2 < len && isAsciiDigit(css.charCodeAt(pos + 2)));
  }
  return false;
}

function consumeCssNumber(css: string, startIndex: number): number {
  const len = css.length;
  let i = startIndex;
  if (i < len && (css.charCodeAt(i) === 43 || css.charCodeAt(i) === 45)) {
    i += 1;
  }
  while (i < len && isAsciiDigit(css.charCodeAt(i))) {
    i += 1;
  }
  if (i + 1 < len && css.charCodeAt(i) === 46 && isAsciiDigit(css.charCodeAt(i + 1))) {
    i += 2;
    while (i < len && isAsciiDigit(css.charCodeAt(i))) {
      i += 1;
    }
  }
  if (i < len && (css.charCodeAt(i) === 69 || css.charCodeAt(i) === 101)) {
    if (i + 1 < len && isAsciiDigit(css.charCodeAt(i + 1))) {
      i += 2;
      while (i < len && isAsciiDigit(css.charCodeAt(i))) {
        i += 1;
      }
    } else if (
      i + 2 < len &&
      (css.charCodeAt(i + 1) === 43 || css.charCodeAt(i + 1) === 45) &&
      isAsciiDigit(css.charCodeAt(i + 2))
    ) {
      i += 3;
      while (i < len && isAsciiDigit(css.charCodeAt(i))) {
        i += 1;
      }
    }
  }
  return i;
}

function scanCssExternalUrlTargets(
  cssText: string,
  onUrlTarget: (rawTarget: string) => void,
): void {
  const len = cssText.length;
  let i = 0;
  let parenDepth = 0;
  const imageSetParenDepths: number[] = [];
  let expectImportString = false;

  while (i < len) {
    const ch = cssText.charCodeAt(i);

    // Whitespace preserves @import expectation per CSS Syntax Level 3.
    if (isAsciiWhitespace(ch)) {
      i += 1;
      continue;
    }

    // Top-level CSS comments (/* ... */) preserve @import expectation and are NEVER matched inside
    // string tokens or unquoted <url-token>s.
    if (ch === 47 && i + 1 < len && cssText.charCodeAt(i + 1) === 42) {
      const end = cssText.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    // Quoted CSS string token (§4.3.5)
    if (ch === 34 || ch === 39) {
      const str = consumeCssStringToken(cssText, i);
      i = str.endIndex;
      if ((expectImportString || imageSetParenDepths.length > 0) && str.value.length > 0) {
        onUrlTarget(str.value);
      }
      expectImportString = false;
      continue;
    }

    // At-keyword (@import, including CSS-escaped identifiers like @\69mport or @\import)
    if (ch === 64) {
      expectImportString = false;
      if (wouldStartCssIdent(cssText, i + 1)) {
        const atIdent = consumeCssIdentSequence(cssText, i + 1);
        i = atIdent.endIndex;
        if (toAsciiLower(atIdent.value) === 'import') {
          expectImportString = true;
        }
      } else {
        i += 1;
      }
      continue;
    }

    // Hash token (§4.3.1: '#' followed by ident char or valid escape consumes the ident sequence
    // as part of the <hash-token>, e.g. #url(...) or #image-set(...) is NOT a function/url token).
    if (ch === 35) {
      expectImportString = false;
      i += 1;
      if (i < len && (isCssIdentChar(cssText.charCodeAt(i)) || isValidCssEscapeAt(cssText, i))) {
        i = consumeCssIdentSequence(cssText, i).endIndex;
      }
      continue;
    }

    // Numeric / dimension token (§4.3.3: e.g. 0url(...), .5url(...), +1e2url(...), 1image-set(...)
    // consumes the trailing ident unit as part of <dimension-token>, NOT a function/url token).
    if (wouldStartCssNumber(cssText, i)) {
      expectImportString = false;
      i = consumeCssNumber(cssText, i);
      if (wouldStartCssIdent(cssText, i)) {
        i = consumeCssIdentSequence(cssText, i).endIndex;
      }
      continue;
    }

    // Ident-like token (url(...), image-set(...), -webkit-image-set(...), including CSS escapes)
    if (wouldStartCssIdent(cssText, i)) {
      expectImportString = false;
      const ident = consumeCssIdentSequence(cssText, i);
      i = ident.endIndex;
      if (i < len && cssText.charCodeAt(i) === 40) {
        const lowerFn = toAsciiLower(ident.value);
        i += 1; // consume '('
        if (lowerFn === 'url') {
          while (i < len && isAsciiWhitespace(cssText.charCodeAt(i))) {
            i += 1;
          }
          if (i < len && (cssText.charCodeAt(i) === 34 || cssText.charCodeAt(i) === 39)) {
            const str = consumeCssStringToken(cssText, i);
            i = str.endIndex;
            if (str.value.length > 0) {
              onUrlTarget(str.value);
            }
            parenDepth += 1;
          } else {
            // Unquoted <url-token> / <bad-url-token> per CSS Syntax Level 3 §4.3.6 & §4.3.15:
            // '/*' is literal (not a comment) and error recovery stops strictly at the first unescaped ')'.
            const urlBodyStart = i;
            let urlBodyEnd = len;
            let rawUrl = '';
            while (i < len) {
              const uc = cssText.charCodeAt(i);
              if (uc === 41) {
                urlBodyEnd = i;
                i += 1;
                break;
              }
              if (uc === 92 && isValidCssEscapeAt(cssText, i)) {
                const esc = decodeCssEscapeAt(cssText, i);
                rawUrl += esc.decoded;
                i = esc.nextIndex;
                continue;
              }
              rawUrl += cssText[i]!;
              i += 1;
            }
            if (rawUrl.length > 0) {
              onUrlTarget(rawUrl);
            }
            // Defense-in-depth (bounded strictly inside url(...)): extract embedded quoted strings
            // such as url(/*c*/"//...") without ever consuming past the closing ')'.
            if (urlBodyEnd > urlBodyStart) {
              const urlBody = cssText.slice(urlBodyStart, urlBodyEnd);
              if (urlBody.includes('"') || urlBody.includes("'")) {
                let j = 0;
                while (j < urlBody.length) {
                  const bc = urlBody.charCodeAt(j);
                  if (bc === 92 && isValidCssEscapeAt(urlBody, j)) {
                    j = decodeCssEscapeAt(urlBody, j).nextIndex;
                    continue;
                  }
                  if (bc === 34 || bc === 39) {
                    const embedded = consumeCssStringToken(urlBody, j);
                    j = embedded.endIndex;
                    if (embedded.value.length > 0) {
                      onUrlTarget(embedded.value);
                    }
                    continue;
                  }
                  j += 1;
                }
              }
            }
          }
        } else if (lowerFn === 'image-set' || lowerFn === '-webkit-image-set') {
          parenDepth += 1;
          imageSetParenDepths.push(parenDepth);
        } else {
          parenDepth += 1;
        }
      }
      continue;
    }

    expectImportString = false;
    if (ch === 40) {
      parenDepth += 1;
    } else if (ch === 41) {
      if (parenDepth > 0) {
        parenDepth -= 1;
        while (
          imageSetParenDepths.length > 0 &&
          imageSetParenDepths[imageSetParenDepths.length - 1]! > parenDepth
        ) {
          imageSetParenDepths.pop();
        }
      }
    }
    i += 1;
  }
}

function unescapeCssStringValue(raw: string): string {
  if (!raw.includes('\\')) {
    return raw;
  }
  let out = '';
  const len = raw.length;
  for (let i = 0; i < len; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch !== 92 || i + 1 >= len) {
      out += raw[i]!;
      continue;
    }
    const next = raw.charCodeAt(i + 1);
    if (next === 10 || next === 12) {
      i += 1;
      continue;
    }
    if (next === 13) {
      i += i + 2 < len && raw.charCodeAt(i + 2) === 10 ? 2 : 1;
      continue;
    }
    // CSS hex escape: 1..6 hex digits + optional single whitespace
    let hexEnd = i + 1;
    while (hexEnd < len && hexEnd < i + 7 && /[0-9a-fA-F]/.test(raw[hexEnd]!)) {
      hexEnd += 1;
    }
    if (hexEnd > i + 1) {
      const cp = Number.parseInt(raw.slice(i + 1, hexEnd), 16);
      if (Number.isSafeInteger(cp) && cp > 0 && cp <= 0x10ffff) {
        out += String.fromCodePoint(cp);
      }
      if (hexEnd < len && isAsciiWhitespace(raw.charCodeAt(hexEnd))) {
        hexEnd +=
          raw.charCodeAt(hexEnd) === 13 && hexEnd + 1 < len && raw.charCodeAt(hexEnd + 1) === 10
            ? 2
            : 1;
      }
      i = hexEnd - 1;
      continue;
    }
    out += raw[i + 1]!;
    i += 1;
  }
  return out;
}

function extractMetaRefreshUrl(decodedContent: string): string | null {
  // HTML5 §4.2.5.3 shared declarative refresh steps.
  const len = decodedContent.length;
  let pos = 0;
  while (pos < len && isAsciiWhitespace(decodedContent.charCodeAt(pos))) {
    pos += 1;
  }
  const digitStart = pos;
  while (pos < len && decodedContent.charCodeAt(pos) >= 48 && decodedContent.charCodeAt(pos) <= 57) {
    pos += 1;
  }
  if (pos === digitStart && (pos >= len || decodedContent.charCodeAt(pos) !== 46)) {
    return null;
  }
  while (
    pos < len &&
    ((decodedContent.charCodeAt(pos) >= 48 && decodedContent.charCodeAt(pos) <= 57) ||
      decodedContent.charCodeAt(pos) === 46)
  ) {
    pos += 1;
  }
  if (pos >= len) {
    return null;
  }
  const sep = decodedContent.charCodeAt(pos);
  if (sep !== 59 && sep !== 44 && !isAsciiWhitespace(sep)) {
    return null;
  }
  while (pos < len && isAsciiWhitespace(decodedContent.charCodeAt(pos))) {
    pos += 1;
  }
  if (pos < len && (decodedContent.charCodeAt(pos) === 59 || decodedContent.charCodeAt(pos) === 44)) {
    pos += 1;
  }
  while (pos < len && isAsciiWhitespace(decodedContent.charCodeAt(pos))) {
    pos += 1;
  }
  if (pos >= len) {
    return null;
  }
  // Optional case-insensitive "url=" prefix
  if (matchesAsciiLowerAt(decodedContent, pos, 'url')) {
    let afterUrl = pos + 3;
    while (afterUrl < len && isAsciiWhitespace(decodedContent.charCodeAt(afterUrl))) {
      afterUrl += 1;
    }
    if (afterUrl < len && decodedContent.charCodeAt(afterUrl) === 61) {
      pos = afterUrl + 1;
      while (pos < len && isAsciiWhitespace(decodedContent.charCodeAt(pos))) {
        pos += 1;
      }
    }
  }
  if (pos >= len) {
    return null;
  }
  const first = decodedContent.charCodeAt(pos);
  if (first === 34 || first === 39) {
    const quoteChar = decodedContent[pos]!;
    pos += 1;
    const closeIdx = decodedContent.indexOf(quoteChar, pos);
    return closeIdx === -1 ? decodedContent.slice(pos) : decodedContent.slice(pos, closeIdx);
  }
  return decodedContent.slice(pos).replace(/[\t\n\f\r ]+$/, '');
}

export interface ArtifactExternalUrlFinding {
  readonly kind: 'external-url' | 'css-proto-rel' | 'html-proto-rel' | 'html-syntax';
  readonly value: string;
}

export interface ArtifactExternalUrlScanResult {
  readonly allowlistedCount: number;
  readonly findings: readonly ArtifactExternalUrlFinding[];
}

export function scanArtifactExternalUrls(options: {
  readonly relPosixPath: string;
  readonly content: string;
  readonly cachedHtmlTags?: readonly HtmlStartTag[];
}): ArtifactExternalUrlScanResult {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid scanArtifactExternalUrls options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const rawRelPosixPath: unknown = safeReadProp(
    rawOptions,
    'relPosixPath',
    'scanArtifactExternalUrls options.relPosixPath',
  );
  if (typeof rawRelPosixPath !== 'string') {
    throw new Error(
      `Invalid relPosixPath "${formatUntrustedValue(rawRelPosixPath)}" (expected string).`,
    );
  }
  const rawContent: unknown = safeReadProp(
    rawOptions,
    'content',
    'scanArtifactExternalUrls options.content',
  );
  if (typeof rawContent !== 'string') {
    throw new Error(`Invalid content "${formatUntrustedValue(rawContent)}" (expected string).`);
  }
  let validatedCachedHtmlTags: readonly HtmlStartTag[] | undefined;
  const rawCachedHtmlTags: unknown = safeReadProp(
    rawOptions,
    'cachedHtmlTags',
    'scanArtifactExternalUrls options.cachedHtmlTags',
  );
  if (rawCachedHtmlTags !== undefined) {
    const cachedTagEntries = safeReadDenseArray(rawCachedHtmlTags, 'cachedHtmlTags');
    const tagsOut: HtmlStartTag[] = [];
    for (let i = 0; i < cachedTagEntries.length; i += 1) {
      const rawTag: unknown = cachedTagEntries[i];
      if (!isPlainObject(rawTag)) {
        throw new Error(
          `Invalid cachedHtmlTags[${i}] "${formatUntrustedValue(rawTag)}" (expected plain object).`,
        );
      }
      const tagName = safeReadProp(rawTag, 'tagName', `cachedHtmlTags[${i}].tagName`);
      const rawText = safeReadProp(rawTag, 'rawText', `cachedHtmlTags[${i}].rawText`);
      const attrEntriesRaw = safeReadProp(rawTag, 'attrEntries', `cachedHtmlTags[${i}].attrEntries`);
      if (typeof tagName !== 'string') {
        throw new Error(
          `Invalid cachedHtmlTags[${i}].tagName "${formatUntrustedValue(tagName)}" (expected string).`,
        );
      }
      if (rawText !== undefined && typeof rawText !== 'string') {
        throw new Error(
          `Invalid cachedHtmlTags[${i}].rawText "${formatUntrustedValue(rawText)}" (expected string).`,
        );
      }
      const attrEntries = safeReadDenseArray(attrEntriesRaw, `cachedHtmlTags[${i}].attrEntries`);
      const validatedAttrs: { readonly name: string; readonly value: string }[] = [];
      for (let j = 0; j < attrEntries.length; j += 1) {
        const rawAttr: unknown = attrEntries[j];
        if (!isPlainObject(rawAttr)) {
          throw new Error(
            `Invalid cachedHtmlTags[${i}].attrEntries[${j}] "${formatUntrustedValue(rawAttr)}" (expected { name: string, value: string }).`,
          );
        }
        const attrName: unknown = safeReadProp(
          rawAttr,
          'name',
          `cachedHtmlTags[${i}].attrEntries[${j}].name`,
        );
        const attrValue: unknown = safeReadProp(
          rawAttr,
          'value',
          `cachedHtmlTags[${i}].attrEntries[${j}].value`,
        );
        if (typeof attrName !== 'string' || typeof attrValue !== 'string') {
          throw new Error(
            `Invalid cachedHtmlTags[${i}].attrEntries[${j}] "${formatUntrustedValue(rawAttr)}" (expected { name: string, value: string }).`,
          );
        }
        validatedAttrs.push({ name: attrName, value: attrValue });
      }
      const attrsMap = new Map<string, string>();
      for (const a of validatedAttrs) {
        if (!attrsMap.has(a.name)) {
          attrsMap.set(a.name, a.value);
        }
      }
      tagsOut.push(
        rawText !== undefined
          ? { tagName, attrs: attrsMap, attrEntries: validatedAttrs, rawText }
          : { tagName, attrs: attrsMap, attrEntries: validatedAttrs },
      );
    }
    validatedCachedHtmlTags = tagsOut;
  }
  const relPosixPath = rawRelPosixPath;
  const content = rawContent;
  const lowerRel = relPosixPath.toLowerCase();
  const isHtml = lowerRel.endsWith('.html');
  const isCss = lowerRel.endsWith('.css');

  let allowlistedCount = 0;
  const seenValues = new Set<string>();
  const findings: ArtifactExternalUrlFinding[] = [];
  const recordFinding = (
    kind: ArtifactExternalUrlFinding['kind'],
    value: string,
  ): void => {
    const dedupeKey = `${kind}:${value}`;
    if (!seenValues.has(dedupeKey)) {
      seenValues.add(dedupeKey);
      findings.push({ kind, value });
    }
  };

  const scanPlainUrlsInText = (sourceText: string): void => {
    const urlRe = new RegExp(EXTERNAL_URL_FULL_RE.source, EXTERNAL_URL_FULL_RE.flags);
    const schemeRe = /(?:https?|wss?):\/\//gi;
    for (;;) {
      const match = urlRe.exec(sourceText);
      if (match === null) {
        break;
      }
      const rawMatch = match[0];
      const tokenStart = match.index;
      const tokenEnd = tokenStart + rawMatch.length;
      let cursor = tokenStart;
      let segmentStart = 0;
      let insideVerifiedSvgToken = false;

      while (cursor < tokenEnd) {
        const w3cPrefix = matchPercentEncodedSvgXmlnsPrefixAt(
          sourceText,
          cursor,
          tokenEnd,
          insideVerifiedSvgToken,
          segmentStart,
        );
        if (w3cPrefix !== null) {
          allowlistedCount += 1;
          insideVerifiedSvgToken = true;
          const searchStart = cursor + w3cPrefix.length + 3;
          segmentStart = searchStart;
          if (searchStart >= tokenEnd) {
            break;
          }
          schemeRe.lastIndex = searchStart;
          const sm = schemeRe.exec(sourceText);
          if (sm === null || sm.index + sm[0].length >= tokenEnd) {
            break;
          }
          cursor = sm.index;
          continue;
        }

        const candidate = normalizeCandidateExternalUrl(
          cursor === tokenStart ? rawMatch : sourceText.slice(cursor, tokenEnd),
        );
        if (candidate.length > 0) {
          if (isAllowlistedArtifactUrl(relPosixPath, candidate)) {
            allowlistedCount += 1;
          } else {
            recordFinding('external-url', candidate);
          }
        }
        break;
      }
    }
  };

  const inspectCssUrlTarget = (rawTarget: string): void => {
    const effective = rawTarget
      .replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '')
      .replace(/[\t\n\r]+/g, '');
    if (effective.length === 0) {
      return;
    }
    if (/^[/\\]{2}/.test(effective)) {
      recordFinding('css-proto-rel', effective);
    } else if (/^(?:https?|wss?):/i.test(effective)) {
      const normalized = normalizeCandidateExternalUrl(effective);
      if (!isAllowlistedArtifactUrl(relPosixPath, normalized)) {
        recordFinding('external-url', normalized);
      }
    }
  };

  const checkCssUrlsInText = (cssText: string): void => {
    scanCssExternalUrlTargets(cssText, inspectCssUrlTarget);
  };

  scanPlainUrlsInText(content);

  if (isCss) {
    checkCssUrlsInText(content);
  }

  if (isHtml) {
    let htmlTags = validatedCachedHtmlTags;
    if (htmlTags === undefined) {
      const scanned = scanHtmlStartTags(content);
      for (const syntaxErr of scanned.syntaxErrors) {
        recordFinding('html-syntax', syntaxErr);
      }
      htmlTags = scanned.tags;
    }

    const inspectDecodedHtmlUrlToken = (rawToken: string): void => {
      // WHATWG URL §4.3: browsers strip leading/trailing C0+space and remove internal ASCII tab/LF/CR.
      const effectiveUrl = rawToken
        .replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '')
        .replace(/[\t\n\r]+/g, '');
      if (effectiveUrl.length === 0) {
        return;
      }
      if (/^[/\\]{2}/.test(effectiveUrl)) {
        recordFinding('html-proto-rel', effectiveUrl);
      } else if (/^(?:https?|wss?):/i.test(effectiveUrl)) {
        const normalized = normalizeCandidateExternalUrl(effectiveUrl);
        if (!isAllowlistedArtifactUrl(relPosixPath, normalized)) {
          recordFinding('external-url', normalized);
        }
      }
    };

    for (const tag of htmlTags) {
      if (tag.tagName === 'style' && tag.rawText !== undefined && tag.rawText.length > 0) {
        checkCssUrlsInText(tag.rawText);
      }

      const isMetaRefreshTag =
        tag.tagName === 'meta' &&
        tag.attrEntries.some((a) => {
          if (a.name !== 'http-equiv') {
            return false;
          }
          const decEquiv = a.value.includes('&') ? decodeHtmlCharReferences(a.value) : a.value;
          return toAsciiLower(decEquiv.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')) === 'refresh';
        });

      for (const attr of tag.attrEntries) {
        if (attr.name === 'style') {
          const hadEntity = attr.value.includes('&');
          const decodedStyle = hadEntity ? decodeHtmlCharReferences(attr.value) : attr.value;
          checkCssUrlsInText(decodedStyle);
          if (hadEntity) {
            scanPlainUrlsInText(decodedStyle);
          }
          continue;
        }

        if (tag.tagName === 'meta' && attr.name === 'content') {
          const hadEntity = attr.value.includes('&');
          const decodedContent = hadEntity ? decodeHtmlCharReferences(attr.value) : attr.value;
          if (isMetaRefreshTag) {
            const refreshUrl = extractMetaRefreshUrl(decodedContent);
            if (refreshUrl !== null && refreshUrl.length > 0) {
              inspectDecodedHtmlUrlToken(refreshUrl);
            }
          }
          for (const m of decodedContent.matchAll(META_URL_PARAM_RE)) {
            const rawTarget = m[1] ?? m[2] ?? (m[3] ?? '').replace(/^['"]/, '');
            if (rawTarget.length > 0) {
              inspectDecodedHtmlUrlToken(rawTarget);
            }
          }
          if (hadEntity) {
            scanPlainUrlsInText(decodedContent);
          }
          continue;
        }

        if (!HTML_URL_ATTR_NAMES.has(attr.name)) {
          continue;
        }
        const hadEntity = attr.value.includes('&');
        const decoded = hadEntity ? decodeHtmlCharReferences(attr.value) : attr.value;
        let urlCandidates: string[];
        if (attr.name === 'srcset' || attr.name === 'imagesrcset') {
          urlCandidates = decoded
            .split(',')
            .map((entry) => entry.replace(/^[\t\n\f\r ]+/, '').split(/[\t\n\f\r ]+/)[0] ?? '')
            .filter((token) => token.length > 0);
        } else if (attr.name === 'ping') {
          urlCandidates = decoded.split(/[\t\n\f\r ]+/).filter((token) => token.length > 0);
        } else {
          urlCandidates = decoded.length > 0 ? [decoded] : [];
        }

        for (const rawToken of urlCandidates) {
          inspectDecodedHtmlUrlToken(rawToken);
        }

        if (hadEntity) {
          scanPlainUrlsInText(decoded);
        }
      }
    }
  }

  return {
    allowlistedCount,
    findings,
  };
}

export function parseBuildCliArgs(
  argv: readonly string[],
  repoRoot: string = REPO_ROOT,
): BuildCliOptions {
  const validatedArgv = validateCliArgv(argv);
  let outDir = path.join(resolveSafeRepoRoot(repoRoot), 'dist');
  let verifyReproducible = false;
  let json = false;
  let help = false;

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--verify-reproducible') {
      verifyReproducible = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--out-dir') {
      const next = validatedArgv[i + 1];
      if (
        next === undefined ||
        next.trim().length === 0 ||
        next.trimStart().startsWith('-') ||
        CONTROL_CHARS_RE.test(next)
      ) {
        throw new Error('Option --out-dir requires a non-empty directory path.');
      }
      assertSafeWindowsPathSegments(next, next, '--out-dir');
      outDir = path.resolve(process.cwd(), next);
      assertSafeWindowsPathSegments(outDir, next, '--out-dir');
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length);
      if (
        value.trim().length === 0 ||
        value.trimStart().startsWith('-') ||
        CONTROL_CHARS_RE.test(value)
      ) {
        throw new Error('Option --out-dir requires a non-empty directory path.');
      }
      assertSafeWindowsPathSegments(value, value, '--out-dir');
      outDir = path.resolve(process.cwd(), value);
      assertSafeWindowsPathSegments(outDir, value, '--out-dir');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  return {
    outDir,
    verifyReproducible,
    json,
    help,
  };
}

const WINDOWS_RESERVED_DEVICE_RE =
  /^(?:(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(?:\.|$)|conin\$|conout\$)/i;

export function validateWindowsPathPrefix(
  rawOrResolved: string,
  displayLabel: string,
  contextLabel: string = 'outDir',
): string | null {
  if (process.platform !== 'win32') {
    return null;
  }
  if (/^[/\\]{2}/.test(rawOrResolved)) {
    return `Refusing unsafe ${contextLabel} "${displayLabel}": Windows device, NT, extended-length, and UNC network path prefixes are forbidden.`;
  }
  if (/^[A-Za-z]:(?![/\\])/.test(rawOrResolved)) {
    return `Refusing unsafe ${contextLabel} "${displayLabel}": Windows drive-relative paths are forbidden.`;
  }
  return null;
}

export function validateWindowsPathSegments(
  rawOrResolved: string,
  displayLabel: string,
  contextLabel: string = 'outDir',
): string | null {
  if (process.platform !== 'win32') {
    return null;
  }
  const prefixErr = validateWindowsPathPrefix(rawOrResolved, displayLabel, contextLabel);
  if (prefixErr !== null) {
    return prefixErr;
  }
  const parsed = path.parse(rawOrResolved);
  const remainder = rawOrResolved.slice(parsed.root.length);
  const rawSegments = remainder.split(/[/\\]+/).filter((seg) => seg.length > 0);
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..') {
      continue;
    }
    if (seg.trim().length === 0) {
      return `Refusing unsafe ${contextLabel} "${displayLabel}": whitespace-only path segment is forbidden on Windows.`;
    }
    if (/[.\s]$/.test(seg)) {
      return `Refusing unsafe ${contextLabel} "${displayLabel}": path segment "${seg}" ending with a dot or whitespace is forbidden on Windows.`;
    }
    if (seg.includes(':')) {
      return `Refusing unsafe ${contextLabel} "${displayLabel}": colon/NTFS stream in segment "${seg}" is forbidden on Windows.`;
    }
    if (WINDOWS_ILLEGAL_SEGMENT_CHARS_RE.test(seg)) {
      return `Refusing unsafe ${contextLabel} "${displayLabel}": illegal Windows character in segment "${seg}" is forbidden.`;
    }
    if (WINDOWS_RESERVED_DEVICE_RE.test(seg)) {
      return `Refusing unsafe ${contextLabel} "${displayLabel}": Windows reserved device name "${seg}" is forbidden.`;
    }
  }
  return null;
}

function assertSafeWindowsPathSegments(
  rawOrResolved: string,
  displayLabel: string,
  contextLabel: string = 'outDir',
): void {
  const err = validateWindowsPathSegments(rawOrResolved, displayLabel, contextLabel);
  if (err !== null) {
    throw new Error(err);
  }
}

function resolveOptionalHomeDir(): string | null {
  try {
    const raw = os.homedir();
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return null;
    }
    return path.resolve(raw);
  } catch {
    return null;
  }
}

export function formatUntrustedValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  try {
    return isSafeArray(value) ? '[Array]' : '[Object]';
  } catch {
    return '[Object]';
  }
}

export function formatUnknownError(err: unknown): string {
  try {
    if (err instanceof Error) {
      try {
        const msg: unknown = err.message;
        return typeof msg === 'string' ? msg : formatUntrustedValue(msg);
      } catch {
        return '[Error]';
      }
    }
  } catch {
    return '[Object]';
  }
  return formatUntrustedValue(err);
}

function resolveSafeRepoRoot(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawRepoRoot)
  ) {
    throw new Error(
      `Refusing unsafe repoRoot "${formatUntrustedValue(rawRepoRoot)}": path must be a non-empty string without NUL or ASCII control characters.`,
    );
  }
  assertSafeWindowsPathSegments(rawRepoRoot, rawRepoRoot, 'repoRoot');
  const resolved = path.resolve(rawRepoRoot);
  assertSafeWindowsPathSegments(resolved, rawRepoRoot, 'repoRoot');
  if (pathsEqual(path.parse(resolved).root, resolved)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

export function assertSafeOutDir(outDir: string, repoRoot: string = REPO_ROOT): string {
  if (typeof outDir !== 'string' || outDir.trim().length === 0 || CONTROL_CHARS_RE.test(outDir)) {
    throw new Error(
      'Refusing unsafe outDir: path must be a non-empty string without NUL or ASCII control characters.',
    );
  }
  assertSafeWindowsPathSegments(outDir, outDir);

  const target = path.resolve(outDir);
  assertSafeWindowsPathSegments(target, target);
  const root = resolveSafeRepoRoot(repoRoot);
  const tmpRoot = path.resolve(os.tmpdir());
  const homeDir = resolveOptionalHomeDir();

  const realRoot = resolveCanonicalThroughExistingAncestor(root, 'repoRoot');
  if (pathsEqual(path.parse(realRoot).root, realRoot)) {
    throw new Error(
      `Refusing unsafe repoRoot "${root}": resolves to a filesystem root.`,
    );
  }
  const realTmpRoot = resolveCanonicalThroughExistingAncestor(tmpRoot, 'tmpdir');
  const realHomeDir =
    homeDir !== null ? tryResolveCanonicalThroughExistingAncestor(homeDir) : null;

  if (pathsEqual(path.parse(target).root, target)) {
    throw new Error(`Refusing unsafe outDir "${target}": cannot target a filesystem root.`);
  }

  let existingStat: fs.Stats | null = null;
  try {
    existingStat = fs.lstatSync(target);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') {
      throw new Error(
        `Refusing unsafe outDir "${target}": path traverses through an ancestor that is not a directory.`,
      );
    }
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  if (existingStat !== null) {
    if (existingStat.isSymbolicLink()) {
      throw new Error(`Refusing unsafe outDir "${target}": target must not be a symbolic link.`);
    }
    if (!existingStat.isDirectory()) {
      throw new Error(`Refusing unsafe outDir "${target}": existing target is not a directory.`);
    }
  }

  const canonicalTarget = resolveCanonicalThroughExistingAncestor(target, 'outDir');
  assertSafeWindowsPathSegments(canonicalTarget, target);

  for (const candidate of [target, canonicalTarget]) {
    if (pathsEqual(path.parse(candidate).root, candidate)) {
      throw new Error(`Refusing unsafe outDir "${target}": resolves to a filesystem root.`);
    }
    if (
      (homeDir !== null && pathsEqual(candidate, homeDir)) ||
      (realHomeDir !== null && pathsEqual(candidate, realHomeDir))
    ) {
      throw new Error(`Refusing unsafe outDir "${target}": cannot target user home directory.`);
    }
    if (pathsEqual(candidate, root) || pathsEqual(candidate, realRoot)) {
      throw new Error(`Refusing unsafe outDir "${target}": cannot target repository root.`);
    }
    if (pathsEqual(candidate, tmpRoot) || pathsEqual(candidate, realTmpRoot)) {
      throw new Error(`Refusing unsafe outDir "${target}": cannot target OS temporary root.`);
    }
    if (
      isStrictSubpath(candidate, root) ||
      isStrictSubpath(candidate, realRoot) ||
      (homeDir !== null && isStrictSubpath(candidate, homeDir)) ||
      (realHomeDir !== null && isStrictSubpath(candidate, realHomeDir)) ||
      isStrictSubpath(candidate, tmpRoot) ||
      isStrictSubpath(candidate, realTmpRoot)
    ) {
      throw new Error(
        `Refusing unsafe outDir "${target}": cannot target an ancestor of repository root, user home directory, or temp root.`,
      );
    }
  }

  const insideRepo = isStrictSubpath(realRoot, canonicalTarget);
  const insideTmp = isStrictSubpath(realTmpRoot, canonicalTarget);

  if (!insideRepo && !insideTmp) {
    throw new Error(
      `Refusing unsafe outDir "${target}": target must be strictly inside repository root ("${realRoot}") or OS temp directory ("${realTmpRoot}").`,
    );
  }

  if (insideRepo) {
    const relPosix = toPosixRelative(realRoot, canonicalTarget);
    const segments = relPosix.split('/').filter((segment) => segment.length > 0);
    const topSegment = segments[0];
    if (topSegment === undefined || topSegment === '.' || topSegment === '..') {
      throw new Error(`Refusing unsafe outDir "${target}": invalid relative path inside repository.`);
    }
    const topLower = topSegment.toLowerCase();
    if (PROTECTED_REPO_ENTRIES.has(topLower) || topLower.startsWith('.git')) {
      throw new Error(
        `Refusing unsafe outDir "${target}": protected repository entry "${topSegment}" cannot be cleaned.`,
      );
    }
  }

  return canonicalTarget;
}

function validateReferencedFile(
  resolvedOutDir: string,
  realOutDir: string,
  relRef: string,
  label: string,
  exactDiskFiles: ReadonlySet<string> | null,
  errors: string[],
  verifiedRegularFileSizes?: ReadonlyMap<string, number>,
): void {
  if (relRef.trim().length === 0) {
    errors.push(`${label}: reference path must be non-empty.`);
    return;
  }
  if (relRef.includes('\0') || relRef.includes('\\')) {
    errors.push(`${label}: reference "${relRef}" contains invalid characters or backslashes.`);
    return;
  }
  if (path.isAbsolute(relRef) || relRef.startsWith('/') || /^[a-zA-Z]:/.test(relRef)) {
    errors.push(`${label}: reference "${relRef}" must be relative.`);
    return;
  }
  const segments = relRef.split('/');
  if (segments.includes('..')) {
    errors.push(`${label}: reference "${relRef}" contains forbidden ".." traversal.`);
    return;
  }

  const absPath = path.resolve(resolvedOutDir, relRef);
  if (!isStrictSubpath(resolvedOutDir, absPath)) {
    errors.push(`${label}: reference "${relRef}" escapes output directory.`);
    return;
  }

  if (verifiedRegularFileSizes !== undefined) {
    const normalizedRef = normalizeLeadingDotSlash(relRef);
    const knownSize = verifiedRegularFileSizes.get(normalizedRef);
    if (knownSize !== undefined) {
      if (knownSize <= 0) {
        errors.push(`${label}: referenced file is empty ("${relRef}").`);
      }
      return;
    }
    if (exactDiskFiles !== null) {
      if (exactDiskFiles.has(normalizedRef)) {
        errors.push(`${label}: referenced file could not be read ("${relRef}").`);
        return;
      }
      const lowerRef = normalizedRef.toLowerCase();
      for (const candidate of exactDiskFiles) {
        if (candidate !== normalizedRef && candidate.toLowerCase() === lowerRef) {
          errors.push(
            `${label}: referenced file "${relRef}" has a filename case mismatch against on-disk files.`,
          );
          return;
        }
      }
    }
    errors.push(`${label}: referenced file does not exist ("${relRef}").`);
    return;
  }

  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(absPath);
  } catch {
    errors.push(`${label}: referenced file does not exist ("${relRef}").`);
    return;
  }

  if (stat.isSymbolicLink()) {
    errors.push(`${label}: referenced file must not be a symlink ("${relRef}").`);
    return;
  }
  if (!stat.isFile()) {
    errors.push(`${label}: referenced path is not a regular file ("${relRef}").`);
    return;
  }
  if (stat.size <= 0) {
    errors.push(`${label}: referenced file is empty ("${relRef}").`);
    return;
  }

  const realFile = safeRealpath(absPath);
  if (!isStrictSubpath(realOutDir, realFile)) {
    errors.push(`${label}: resolved realpath of "${relRef}" escapes output directory.`);
    return;
  }

  if (exactDiskFiles !== null) {
    const normalizedRef = normalizeLeadingDotSlash(relRef);
    if (!exactDiskFiles.has(normalizedRef)) {
      errors.push(
        `${label}: referenced file "${relRef}" has a filename case mismatch against on-disk files.`,
      );
    }
  }
}

function scanOutputTreeForIntegrity(
  currentDir: string,
  resolvedOutDir: string,
  exactDiskFiles: Set<string>,
  errors: string[],
): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch (err: unknown) {
    const relDir = toPosixRelative(resolvedOutDir, currentDir) || '.';
    const msg = formatUnknownError(err);
    errors.push(`Failed to read directory "${relDir}": ${msg}`);
    return false;
  }

  entries.sort((a, b) => compareAscii(a.name, b.name));
  let allDirsReadable = true;

  for (const entry of entries) {
    const absPath = path.join(currentDir, entry.name);
    const relPosix = toPosixRelative(resolvedOutDir, absPath);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(absPath);
    } catch (err: unknown) {
      const msg = formatUnknownError(err);
      errors.push(`Failed to inspect "${relPosix}": ${msg}`);
      continue;
    }

    if (stat.isSymbolicLink()) {
      errors.push(`Symlink is forbidden inside build output: "${relPosix}".`);
      continue;
    }
    if (stat.isDirectory()) {
      const subOk = scanOutputTreeForIntegrity(absPath, resolvedOutDir, exactDiskFiles, errors);
      if (!subOk) {
        allDirsReadable = false;
      }
      continue;
    }
    if (stat.isFile()) {
      exactDiskFiles.add(relPosix);
      if (stat.size === 0) {
        errors.push(`Zero-byte file is forbidden inside build output: "${relPosix}".`);
      }
      continue;
    }
    errors.push(`Non-regular filesystem entry is forbidden inside build output: "${relPosix}".`);
  }

  return allDirsReadable;
}

function readRequiredRegularTextFile(
  filePath: string,
  label: string,
  realOutDir: string,
  exactDiskFiles: ReadonlySet<string> | null,
  errors: string[],
): string | null {
  let stat: fs.BigIntStats;
  try {
    stat = fs.lstatSync(filePath, { bigint: true });
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      errors.push(`Missing required file: ${label}.`);
    } else {
      const msg = formatUnknownError(err);
      errors.push(`Failed to inspect required file ${label}: ${msg}`);
    }
    return null;
  }

  if (stat.isSymbolicLink()) {
    errors.push(`${label} must be a regular file, not a symlink.`);
    return null;
  }
  if (!stat.isFile()) {
    errors.push(`${label} must be a regular file.`);
    return null;
  }
  if (stat.size <= 0n) {
    errors.push(`${label} must not be empty.`);
    return null;
  }

  const realFile = safeRealpath(filePath);
  if (!isStrictSubpath(realOutDir, realFile)) {
    errors.push(`${label}: resolved realpath escapes output directory.`);
    return null;
  }

  const realRel = toPosixRelative(realOutDir, realFile);
  if (exactDiskFiles !== null && !exactDiskFiles.has(label)) {
    const lowerLabel = label.toLowerCase();
    let actualOnDisk: string | null = null;
    for (const candidate of exactDiskFiles) {
      if (candidate.toLowerCase() === lowerLabel) {
        actualOnDisk = candidate;
        break;
      }
    }
    if (actualOnDisk !== null) {
      errors.push(
        `Required file "${label}" has a filename case mismatch against on-disk files (found "${actualOnDisk}").`,
      );
    } else if (realRel.toLowerCase() === lowerLabel && realRel !== label) {
      errors.push(
        `Required file "${label}" has a filename case mismatch against on-disk files (found "${realRel}").`,
      );
    } else {
      errors.push(`${label} traverses a symlinked ancestor inside build output.`);
      return null;
    }
  } else if (realRel !== label) {
    if (realRel.toLowerCase() === label.toLowerCase()) {
      errors.push(
        `Required file "${label}" has a filename case mismatch against on-disk files (found "${realRel}").`,
      );
    } else {
      errors.push(`${label} traverses a symlinked ancestor inside build output.`);
      return null;
    }
  }

  const readRes = readRegularFileSafeBounded({
    filePath,
    maxBytes: DEFAULT_MAX_ARTIFACT_READ_BYTES,
    minBytes: 1,
    label,
    expectedStat: stat,
  });
  if (!readRes.ok) {
    errors.push(`Failed to read required file ${label}: ${readRes.error}`);
    return null;
  }
  const rawBuf = readRes.buffer;

  try {
    return STRICT_UTF8_DECODER.decode(rawBuf);
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    errors.push(`Required file ${label} is not valid UTF-8: ${msg}`);
    return null;
  }
}

export interface BuildOutputSnapshotInput {
  readonly resolvedOutDir: string;
  readonly realOutDir: string;
  readonly exactDiskFiles: ReadonlySet<string> | null;
  readonly verifiedRegularFileSizes?: ReadonlyMap<string, number>;
  readonly indexHtmlContent: string | null;
  readonly viteManifestRaw: string | null;
  readonly licenseText: string | null;
  readonly preErrors?: readonly string[];
}

export function verifyBuildOutputFromSnapshot(
  snapshot: BuildOutputSnapshotInput,
): BuildVerificationResult {
  const rawSnapshot: unknown = snapshot;
  if (!isPlainObject(rawSnapshot)) {
    throw new Error(
      `Invalid build output snapshot "${formatUntrustedValue(rawSnapshot)}" (expected plain object).`,
    );
  }
  const rawResolvedOutDir = safeReadProp(
    rawSnapshot,
    'resolvedOutDir',
    'build output snapshot.resolvedOutDir',
  );
  if (typeof rawResolvedOutDir !== 'string' || rawResolvedOutDir.trim().length === 0) {
    throw new Error(
      `Invalid build output snapshot.resolvedOutDir "${formatUntrustedValue(rawResolvedOutDir)}" (expected non-empty string).`,
    );
  }
  const resolvedOutDir = rawResolvedOutDir;

  const rawRealOutDir = safeReadProp(
    rawSnapshot,
    'realOutDir',
    'build output snapshot.realOutDir',
  );
  if (typeof rawRealOutDir !== 'string' || rawRealOutDir.trim().length === 0) {
    throw new Error(
      `Invalid build output snapshot.realOutDir "${formatUntrustedValue(rawRealOutDir)}" (expected non-empty string).`,
    );
  }
  const realOutDir = rawRealOutDir;

  const rawExactDiskFiles = safeReadProp(
    rawSnapshot,
    'exactDiskFiles',
    'build output snapshot.exactDiskFiles',
  );
  let exactFileLookup: ReadonlySet<string> | null = null;
  if (rawExactDiskFiles !== null) {
    if (!utilTypes.isSet(rawExactDiskFiles)) {
      throw new Error(
        `Invalid build output snapshot.exactDiskFiles "${formatUntrustedValue(rawExactDiskFiles)}" (expected Set<string> or null).`,
      );
    }
    const copiedSet = new Set<string>();
    try {
      let count = 0;
      for (const item of Set.prototype.values.call(rawExactDiskFiles) as IterableIterator<unknown>) {
        count += 1;
        if (count > MAX_SAFE_RELEASE_ARRAY_LENGTH) {
          throw new Error(
            `Invalid build output snapshot.exactDiskFiles: size exceeds safety limit ${MAX_SAFE_RELEASE_ARRAY_LENGTH}.`,
          );
        }
        if (typeof item !== 'string') {
          throw new Error(
            `Invalid build output snapshot.exactDiskFiles entry "${formatUntrustedValue(item)}" (expected string).`,
          );
        }
        copiedSet.add(item);
      }
    } catch (err: unknown) {
      if (err instanceof Error && err.message.startsWith('Invalid build output snapshot.exactDiskFiles')) {
        throw err;
      }
      throw new Error(
        `Invalid build output snapshot.exactDiskFiles: failed iterating set (${formatUnknownError(err)}).`,
      );
    }
    exactFileLookup = copiedSet;
  }

  const rawVerifiedSizes = safeReadProp(
    rawSnapshot,
    'verifiedRegularFileSizes',
    'build output snapshot.verifiedRegularFileSizes',
  );
  let verifiedRegularFileSizes: ReadonlyMap<string, number> | undefined;
  if (rawVerifiedSizes !== undefined) {
    if (!utilTypes.isMap(rawVerifiedSizes)) {
      throw new Error(
        `Invalid build output snapshot.verifiedRegularFileSizes "${formatUntrustedValue(rawVerifiedSizes)}" (expected Map<string, number>).`,
      );
    }
    const copiedMap = new Map<string, number>();
    try {
      let count = 0;
      for (const pair of Map.prototype.entries.call(rawVerifiedSizes) as IterableIterator<[unknown, unknown]>) {
        count += 1;
        if (count > MAX_SAFE_RELEASE_ARRAY_LENGTH) {
          throw new Error(
            `Invalid build output snapshot.verifiedRegularFileSizes: size exceeds safety limit ${MAX_SAFE_RELEASE_ARRAY_LENGTH}.`,
          );
        }
        const [k, v] = pair;
        if (typeof k !== 'string' || typeof v !== 'number' || !Number.isFinite(v)) {
          throw new Error(
            `Invalid build output snapshot.verifiedRegularFileSizes entry (${formatUntrustedValue(k)} => ${formatUntrustedValue(v)}).`,
          );
        }
        copiedMap.set(k, v);
      }
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        err.message.startsWith('Invalid build output snapshot.verifiedRegularFileSizes')
      ) {
        throw err;
      }
      throw new Error(
        `Invalid build output snapshot.verifiedRegularFileSizes: failed iterating map (${formatUnknownError(err)}).`,
      );
    }
    verifiedRegularFileSizes = copiedMap;
  }

  const readNullableText = (key: string): string | null => {
    const val = safeReadProp(rawSnapshot, key, `build output snapshot.${key}`);
    if (val !== null && typeof val !== 'string') {
      throw new Error(
        `Invalid build output snapshot.${key} "${formatUntrustedValue(val)}" (expected string or null).`,
      );
    }
    return val;
  };
  const indexHtmlContent = readNullableText('indexHtmlContent');
  const viteManifestRaw = readNullableText('viteManifestRaw');
  const licenseText = readNullableText('licenseText');

  const rawPreErrors = safeReadProp(
    rawSnapshot,
    'preErrors',
    'build output snapshot.preErrors',
  );
  const errors: string[] = [];
  if (rawPreErrors !== undefined) {
    const preErrorEntries = safeReadDenseArray(rawPreErrors, 'build output snapshot.preErrors');
    for (let i = 0; i < preErrorEntries.length; i += 1) {
      const item: unknown = preErrorEntries[i];
      if (typeof item !== 'string') {
        throw new Error(
          `Invalid build output snapshot.preErrors[${i}] "${formatUntrustedValue(item)}" (expected string).`,
        );
      }
      errors.push(item);
    }
  }
  const scripts: string[] = [];
  const stylesheets: string[] = [];
  const modulePreloads: string[] = [];

  // Fail closed when any required artifact snapshot is null and preErrors did not already record an error for it.
  const requiredSnapshots: ReadonlyArray<readonly [string, string | null]> = [
    ['index.html', indexHtmlContent],
    ['.vite/manifest.json', viteManifestRaw],
    ['.vite/license.md', licenseText],
  ];
  for (const [reqLabel, reqContent] of requiredSnapshots) {
    if (reqContent === null && !errors.some((e) => e.includes(reqLabel))) {
      errors.push(`Missing required file: ${reqLabel}.`);
    }
  }

  if (indexHtmlContent !== null) {
    const htmlScan = scanHtmlStartTags(indexHtmlContent);
    for (const syntaxErr of htmlScan.syntaxErrors) {
      errors.push(syntaxErr);
    }
    const startTags = htmlScan.tags;
    const seenScripts = new Set<string>();
    const seenStylesheets = new Set<string>();
    const seenModulePreloads = new Set<string>();
    const reportedForbiddenTags = new Set<string>();
    let reportedRootAbsolute = false;

    for (const tag of startTags) {
      if (tag.tagName === 'base') {
        if (!reportedForbiddenTags.has('base')) {
          reportedForbiddenTags.add('base');
          const baseHref = tag.attrs.get('href');
          errors.push(
            baseHref !== undefined
              ? `index.html contains forbidden <base href="${baseHref}"> tag that breaks relative "./assets/" subpath deployment.`
              : 'index.html contains forbidden <base> tag in release entry shell.',
          );
        }
      } else if (FORBIDDEN_RELEASE_HTML_TAGS.has(tag.tagName)) {
        if (!reportedForbiddenTags.has(tag.tagName)) {
          reportedForbiddenTags.add(tag.tagName);
          errors.push(
            `index.html contains forbidden <${tag.tagName}> tag in strict release HTML entry shell.`,
          );
        }
      }

      for (const attr of tag.attrEntries) {
        if ((attr.name === 'src' || attr.name === 'href') && /^[\t\n\f\r ]*\/assets\//i.test(attr.value)) {
          if (!reportedRootAbsolute) {
            errors.push(
              `index.html contains forbidden root-absolute "/assets/" reference: "${attr.value}".`,
            );
            reportedRootAbsolute = true;
          }
        }
      }

      if (tag.tagName === 'script') {
        const srcValues = tag.attrEntries
          .filter((attr) => attr.name === 'src')
          .map((attr) => attr.value);
        if (srcValues.length > 1) {
          errors.push('index.html contains duplicate src attribute on <script>.');
        }
        for (const src of srcValues) {
          scripts.push(src);
          const normalized = normalizeLeadingDotSlash(src);
          if (seenScripts.has(normalized)) {
            errors.push(`index.html contains duplicate <script src> reference: "${src}".`);
          } else {
            seenScripts.add(normalized);
          }

          if (/^(?:https?:)?\/\//i.test(src)) {
            errors.push(`index.html contains forbidden external script reference: "${src}".`);
            continue;
          }
          if (/^data:/i.test(src)) {
            errors.push(`index.html script reference must not use a data: URI: "${src}".`);
            continue;
          }
          if (!src.startsWith('./assets/')) {
            errors.push(`index.html script reference must start with "./assets/": "${src}".`);
          }
          validateReferencedFile(
            resolvedOutDir,
            realOutDir,
            src,
            'index.html <script>',
            exactFileLookup,
            errors,
            verifiedRegularFileSizes,
          );
        }
      } else if (tag.tagName === 'link') {
        const relValues = tag.attrEntries
          .filter((attr) => attr.name === 'rel')
          .map((attr) => toAsciiLower(attr.value));
        const hrefValues = tag.attrEntries
          .filter((attr) => attr.name === 'href')
          .map((attr) => attr.value);
        const imageSrcsetValues = tag.attrEntries
          .filter((attr) => attr.name === 'imagesrcset')
          .map((attr) => attr.value);
        if (relValues.length > 1) {
          errors.push('index.html contains duplicate rel attribute on <link>.');
        }
        if (hrefValues.length > 1) {
          errors.push('index.html contains duplicate href attribute on <link>.');
        }
        for (const relVal of relValues) {
          if (relVal.includes('&')) {
            errors.push(
              `index.html <link> rel attribute must not contain HTML character references: "${relVal}".`,
            );
          }
        }
        for (const rawSet of imageSrcsetValues) {
          const candidates = rawSet
            .split(',')
            .map((entry) => entry.replace(/^[\t\n\f\r ]+/, '').split(/[\t\n\f\r ]+/)[0] ?? '')
            .filter((token) => token.length > 0);
          if (candidates.length === 0) {
            errors.push('index.html <link imagesrcset> must not be empty.');
          }
          for (const candidateUrl of candidates) {
            if (/^(?:https?:)?\/\//i.test(candidateUrl)) {
              errors.push(`index.html contains forbidden external <link imagesrcset> reference: "${candidateUrl}".`);
              continue;
            }
            if (!candidateUrl.startsWith('./assets/')) {
              errors.push(`index.html <link imagesrcset> reference must start with "./assets/": "${candidateUrl}".`);
            }
            validateReferencedFile(
              resolvedOutDir,
              realOutDir,
              candidateUrl,
              'index.html <link imagesrcset>',
              exactFileLookup,
              errors,
              verifiedRegularFileSizes,
            );
          }
        }
        if (hrefValues.length === 0) {
          continue;
        }
        const rel = relValues[0] ?? null;
        const relTokens =
          rel !== null
            ? rel
                .split(/[\t\n\f\r ]+/)
                .filter((t) => t.length > 0)
            : [];
        const isStylesheet = relTokens.includes('stylesheet');
        const isModulePreload = relTokens.includes('modulepreload');
        const isPureIcon =
          relValues.length === 1 &&
          relTokens.includes('icon') &&
          relTokens.every((t) => t === 'icon' || t === 'shortcut');

        for (const href of hrefValues) {
          if (/^data:/i.test(href)) {
            if (isPureIcon) {
              continue;
            }
            errors.push(
              `index.html link reference with rel="${rel ?? ''}" must not use a data: URI: "${href}".`,
            );
            continue;
          }

          if (isStylesheet) {
            stylesheets.push(href);
            const normalized = normalizeLeadingDotSlash(href);
            if (seenStylesheets.has(normalized)) {
              errors.push(
                `index.html contains duplicate <link rel="stylesheet"> reference: "${href}".`,
              );
            } else {
              seenStylesheets.add(normalized);
            }
          }
          if (isModulePreload) {
            modulePreloads.push(href);
            const normalized = normalizeLeadingDotSlash(href);
            if (seenModulePreloads.has(normalized)) {
              errors.push(
                `index.html contains duplicate <link rel="modulepreload"> reference: "${href}".`,
              );
            } else {
              seenModulePreloads.add(normalized);
            }
          }

          if (/^(?:https?:)?\/\//i.test(href)) {
            errors.push(`index.html contains forbidden external link reference: "${href}".`);
            continue;
          }
          if (!href.startsWith('./assets/')) {
            errors.push(`index.html link reference must start with "./assets/": "${href}".`);
          }
          validateReferencedFile(
            resolvedOutDir,
            realOutDir,
            href,
            'index.html <link>',
            exactFileLookup,
            errors,
            verifiedRegularFileSizes,
          );
        }
      }
    }

    if (scripts.length < 1) {
      errors.push('index.html must reference at least 1 script asset.');
    }
    if (stylesheets.length < 1) {
      errors.push('index.html must reference at least 1 stylesheet link asset.');
    }
  }

  // 4. Inspect .vite/manifest.json.
  if (viteManifestRaw !== null) {
    let parsedManifest: unknown;
    let manifestParsed = false;
    try {
      parsedManifest = JSON.parse(viteManifestRaw);
      manifestParsed = true;
    } catch (err: unknown) {
      const msg = formatUnknownError(err);
      errors.push(`.vite/manifest.json is not valid JSON: ${msg}`);
    }

    if (manifestParsed) {
      if (!isPlainObject(parsedManifest)) {
        errors.push('.vite/manifest.json root must be a plain JSON object.');
      } else {
        const htmlEntry = hasOwn(parsedManifest, 'index.html')
          ? parsedManifest['index.html']
          : undefined;
        if (!isPlainObject(htmlEntry)) {
          errors.push('.vite/manifest.json is missing required "index.html" entry.');
        } else {
          if (htmlEntry['isEntry'] !== true) {
            errors.push('.vite/manifest.json "index.html" entry must have isEntry === true.');
          }
          const entryFile = htmlEntry['file'];
          if (typeof entryFile !== 'string' || entryFile.trim().length === 0) {
            errors.push(
              '.vite/manifest.json "index.html" entry must have a non-empty string "file".',
            );
          }
          const entryCss = htmlEntry['css'];

          const expectedEntryScripts = new Set<string>();
          const expectedEntryCss = new Set<string>();
          const expectedEntryCssSource = new Map<string, string>();
          const allowedPreloadFiles = new Set<string>();

          if (typeof entryFile === 'string' && entryFile.trim().length > 0) {
            expectedEntryScripts.add(normalizeLeadingDotSlash(entryFile));
          }

          if (isSafeArray(entryCss)) {
            for (const cssItem of entryCss) {
              if (typeof cssItem === 'string' && cssItem.trim().length > 0) {
                const normCss = normalizeLeadingDotSlash(cssItem);
                expectedEntryCss.add(normCss);
                if (!expectedEntryCssSource.has(normCss)) {
                  expectedEntryCssSource.set(normCss, '"index.html".css');
                }
              }
            }
          }

          // Traverse transitive static imports of index.html for modulepreload & split CSS parity.
          const visitedImports = new Set<string>(['index.html']);
          const queue: string[] = [];
          if (isSafeArray(htmlEntry['imports'])) {
            for (const imp of htmlEntry['imports']) {
              if (typeof imp === 'string' && imp.trim().length > 0) {
                queue.push(imp);
              }
            }
          }
          for (let queueHead = 0; queueHead < queue.length; queueHead += 1) {
            const nextKey = queue[queueHead];
            if (nextKey === undefined || visitedImports.has(nextKey)) {
              continue;
            }
            visitedImports.add(nextKey);
            if (!hasOwn(parsedManifest, nextKey)) {
              continue;
            }
            const impChunk = parsedManifest[nextKey];
            if (!isPlainObject(impChunk)) {
              continue;
            }
            const impFile = impChunk['file'];
            if (typeof impFile === 'string' && impFile.trim().length > 0) {
              allowedPreloadFiles.add(normalizeLeadingDotSlash(impFile));
            }
            if (isSafeArray(impChunk['css'])) {
              for (const impCss of impChunk['css']) {
                if (typeof impCss === 'string' && impCss.trim().length > 0) {
                  const normImpCss = normalizeLeadingDotSlash(impCss);
                  expectedEntryCss.add(normImpCss);
                  if (!expectedEntryCssSource.has(normImpCss)) {
                    expectedEntryCssSource.set(normImpCss, `imported chunk "${nextKey}".css`);
                  }
                }
              }
            }
            if (isSafeArray(impChunk['imports'])) {
              for (const nestedImp of impChunk['imports']) {
                if (typeof nestedImp === 'string' && nestedImp.trim().length > 0) {
                  queue.push(nestedImp);
                }
              }
            }
          }

          if (expectedEntryCss.size < 1) {
            errors.push(
              '.vite/manifest.json "index.html" entry must declare at least 1 CSS file (directly or via statically imported chunks).',
            );
          }

          if (indexHtmlContent !== null) {
            const scriptSet = new Set(scripts.map(normalizeLeadingDotSlash));
            const stylesheetSet = new Set(stylesheets.map(normalizeLeadingDotSlash));

            if (typeof entryFile === 'string' && entryFile.trim().length > 0) {
              const normEntryFile = normalizeLeadingDotSlash(entryFile);
              if (!scriptSet.has(normEntryFile)) {
                errors.push(
                  `.vite/manifest.json "index.html".file ("${entryFile}") is not referenced by index.html <script src>.`,
                );
              }
            }

            for (const normCss of expectedEntryCss) {
              if (!stylesheetSet.has(normCss)) {
                const sourceLabel = expectedEntryCssSource.get(normCss) ?? '"index.html".css';
                errors.push(
                  `.vite/manifest.json ${sourceLabel} entry ("${normCss}") is not referenced by index.html <link rel="stylesheet">.`,
                );
              }
            }

            // Reverse parity: reject rogue/stale scripts, stylesheets, or preloads not declared by manifest.
            for (const scriptRef of scripts) {
              const norm = normalizeLeadingDotSlash(scriptRef);
              if (!expectedEntryScripts.has(norm)) {
                errors.push(
                  `index.html <script src> ("${scriptRef}") is not declared by .vite/manifest.json "index.html".file.`,
                );
              }
            }
            for (const sheetRef of stylesheets) {
              const norm = normalizeLeadingDotSlash(sheetRef);
              if (!expectedEntryCss.has(norm)) {
                errors.push(
                  `index.html <link rel="stylesheet"> ("${sheetRef}") is not declared by .vite/manifest.json "index.html".css.`,
                );
              }
            }
            for (const preloadRef of modulePreloads) {
              const norm = normalizeLeadingDotSlash(preloadRef);
              if (!allowedPreloadFiles.has(norm)) {
                errors.push(
                  `index.html <link rel="modulepreload"> ("${preloadRef}") is not declared in .vite/manifest.json "index.html" imports.`,
                );
              }
            }
          }
        }

        const sortedKeys = Object.keys(parsedManifest).sort(compareAscii);
        for (const chunkKey of sortedKeys) {
          const chunk = parsedManifest[chunkKey];
          if (!isPlainObject(chunk)) {
            errors.push(`.vite/manifest.json entry "${chunkKey}" must be a plain object.`);
            continue;
          }

          const chunkFile = chunk['file'];
          if (typeof chunkFile !== 'string' || chunkFile.trim().length === 0) {
            errors.push(
              `.vite/manifest.json entry "${chunkKey}" must have a non-empty string "file".`,
            );
          } else {
            validateReferencedFile(
              resolvedOutDir,
              realOutDir,
              chunkFile,
              `.vite/manifest.json[${chunkKey}].file`,
              exactFileLookup,
              errors,
              verifiedRegularFileSizes,
            );
          }

          for (const arrayField of ['css', 'assets'] as const) {
            const fieldVal = chunk[arrayField];
            if (fieldVal === undefined) {
              continue;
            }
            if (!isSafeArray(fieldVal)) {
              errors.push(
                `.vite/manifest.json entry "${chunkKey}".${arrayField} must be an array of strings.`,
              );
              continue;
            }
            for (const item of fieldVal) {
              if (typeof item !== 'string' || item.trim().length === 0) {
                errors.push(
                  `.vite/manifest.json entry "${chunkKey}".${arrayField} contains a non-string or empty path.`,
                );
                continue;
              }
              validateReferencedFile(
                resolvedOutDir,
                realOutDir,
                item,
                `.vite/manifest.json[${chunkKey}].${arrayField}`,
                exactFileLookup,
                errors,
                verifiedRegularFileSizes,
              );
            }
          }

          for (const importField of ['imports', 'dynamicImports'] as const) {
            const fieldVal = chunk[importField];
            if (fieldVal === undefined) {
              continue;
            }
            if (!isSafeArray(fieldVal)) {
              errors.push(
                `.vite/manifest.json entry "${chunkKey}".${importField} must be an array of strings.`,
              );
              continue;
            }
            for (const refKey of fieldVal) {
              if (typeof refKey !== 'string' || refKey.trim().length === 0) {
                errors.push(
                  `.vite/manifest.json entry "${chunkKey}".${importField} contains an invalid key.`,
                );
                continue;
              }
              if (!hasOwn(parsedManifest, refKey)) {
                errors.push(
                  `.vite/manifest.json entry "${chunkKey}".${importField} references missing chunk key "${refKey}".`,
                );
              }
            }
          }
        }
      }
    }
  }

  // 5. Inspect .vite/license.md.
  if (licenseText !== null) {
    if (licenseText.trim().length === 0) {
      errors.push('.vite/license.md must contain non-whitespace license text.');
    } else if (!/phaser/i.test(licenseText)) {
      errors.push('.vite/license.md must include Phaser third-party license attribution.');
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    scripts,
    stylesheets,
  };
}

export function verifyBuildOutput(outDir: string): BuildVerificationResult {
  const errors: string[] = [];
  const scripts: string[] = [];
  const stylesheets: string[] = [];

  if (typeof outDir !== 'string' || outDir.trim().length === 0 || CONTROL_CHARS_RE.test(outDir)) {
    return {
      ok: false,
      errors: [
        `Invalid outDir "${formatUntrustedValue(outDir)}" (expected non-empty directory path without NUL or ASCII control characters).`,
      ],
      scripts,
      stylesheets,
    };
  }
  const rawWinErr = validateWindowsPathSegments(outDir, outDir, 'outDir');
  if (rawWinErr !== null) {
    return { ok: false, errors: [rawWinErr], scripts, stylesheets };
  }
  const resolvedOutDir = path.resolve(outDir);
  const resolvedWinErr = validateWindowsPathSegments(resolvedOutDir, outDir, 'outDir');
  if (resolvedWinErr !== null) {
    return { ok: false, errors: [resolvedWinErr], scripts, stylesheets };
  }
  const ancestorCheck = findForbiddenSymlinkAncestor(resolvedOutDir);
  if (ancestorCheck.kind === 'symlink') {
    return {
      ok: false,
      errors: [
        `Build output directory "${resolvedOutDir}" traverses forbidden symlink ancestor "${ancestorCheck.ancestor}".`,
      ],
      scripts,
      stylesheets,
    };
  }
  if (ancestorCheck.kind === 'error') {
    return {
      ok: false,
      errors: [
        `Failed to inspect build output ancestor "${ancestorCheck.ancestor}": ${ancestorCheck.message}`,
      ],
      scripts,
      stylesheets,
    };
  }
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedOutDir);
  } catch {
    return {
      ok: false,
      errors: [`Build output directory does not exist: "${resolvedOutDir}".`],
      scripts,
      stylesheets,
    };
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return {
      ok: false,
      errors: [`Build output path is not a regular directory: "${resolvedOutDir}".`],
      scripts,
      stylesheets,
    };
  }

  const realOutDir = safeRealpath(resolvedOutDir);
  const exactDiskFiles = new Set<string>();
  const scanComplete = scanOutputTreeForIntegrity(
    resolvedOutDir,
    resolvedOutDir,
    exactDiskFiles,
    errors,
  );
  const exactFileLookup: ReadonlySet<string> | null = scanComplete ? exactDiskFiles : null;

  const indexHtmlContent = readRequiredRegularTextFile(
    path.join(resolvedOutDir, 'index.html'),
    'index.html',
    realOutDir,
    exactFileLookup,
    errors,
  );
  const viteManifestRaw = readRequiredRegularTextFile(
    path.join(resolvedOutDir, '.vite', 'manifest.json'),
    '.vite/manifest.json',
    realOutDir,
    exactFileLookup,
    errors,
  );
  const licenseText = readRequiredRegularTextFile(
    path.join(resolvedOutDir, '.vite', 'license.md'),
    '.vite/license.md',
    realOutDir,
    exactFileLookup,
    errors,
  );

  return verifyBuildOutputFromSnapshot({
    resolvedOutDir,
    realOutDir,
    exactDiskFiles: exactFileLookup,
    indexHtmlContent,
    viteManifestRaw,
    licenseText,
    preErrors: errors,
  });
}

interface CollectedArtifactFile {
  readonly relPosix: string;
  readonly stat: fs.BigIntStats;
}

function collectSortedRelativeFiles(
  currentDir: string,
  resolvedOutDir: string,
  out: CollectedArtifactFile[],
): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => compareAscii(a.name, b.name));

  for (const entry of entries) {
    const absPath = path.join(currentDir, entry.name);
    const stat = fs.lstatSync(absPath, { bigint: true });
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Symlink encountered while indexing build artifacts: "${toPosixRelative(resolvedOutDir, absPath)}".`,
      );
    }
    if (stat.isDirectory()) {
      collectSortedRelativeFiles(absPath, resolvedOutDir, out);
    } else if (stat.isFile()) {
      const relPosix = toPosixRelative(resolvedOutDir, absPath);
      if (relPosix === BUILD_MANIFEST_FILENAME) {
        continue;
      }
      if (relPosix.toLowerCase() === BUILD_MANIFEST_FILENAME) {
        throw new Error(
          `Mis-cased build manifest file "${relPosix}" encountered while indexing build artifacts (expected exact "${BUILD_MANIFEST_FILENAME}").`,
        );
      }
      out.push({ relPosix, stat });
    } else {
      throw new Error(
        `Non-regular file encountered while indexing build artifacts: "${toPosixRelative(resolvedOutDir, absPath)}".`,
      );
    }
  }
}

function resolveVitePackageJsonPath(): string {
  const toolRequire = createRequire(import.meta.url);
  return toolRequire.resolve('vite/package.json');
}

const MAX_METADATA_JSON_BYTES = 4 * 1024 * 1024; // 4 MiB safety cap for package.json metadata

function readReleasePackageMetadata(repoRoot: string): ReleasePackageMetadata {
  const pkgPath = path.join(repoRoot, 'package.json');
  const pkgRead = readRegularFileSafeBounded({
    filePath: pkgPath,
    maxBytes: MAX_METADATA_JSON_BYTES,
    minBytes: 1,
    label: `package.json "${pkgPath}"`,
  });
  if (!pkgRead.ok) {
    throw new Error(`Invalid package.json metadata at "${pkgPath}": ${pkgRead.error}`);
  }
  let rawPkg: unknown;
  try {
    rawPkg = JSON.parse(STRICT_UTF8_DECODER.decode(pkgRead.buffer));
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`Invalid package.json metadata at "${pkgPath}": ${msg}`);
  }
  if (!isPlainObject(rawPkg)) {
    throw new Error(`Invalid package.json metadata at "${pkgPath}".`);
  }
  const pkg = rawPkg as PackageJsonShape;

  const packageName =
    typeof pkg.name === 'string' && pkg.name.trim().length > 0 ? pkg.name.trim() : null;
  const packageVersion =
    typeof pkg.version === 'string' && pkg.version.trim().length > 0 ? pkg.version.trim() : null;
  const phaserVersion =
    isPlainObject(pkg.dependencies) &&
    hasOwn(pkg.dependencies, 'phaser') &&
    typeof pkg.dependencies['phaser'] === 'string' &&
    pkg.dependencies['phaser'].trim().length > 0
      ? pkg.dependencies['phaser'].trim()
      : null;

  if (packageName === null || packageVersion === null || phaserVersion === null) {
    throw new Error(`Invalid package.json metadata at "${pkgPath}".`);
  }

  let vitePkgPath: string;
  try {
    vitePkgPath = resolveVitePackageJsonPath();
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`Invalid installed Vite package metadata: ${msg}`);
  }
  const vitePkgRead = readRegularFileSafeBounded({
    filePath: vitePkgPath,
    maxBytes: MAX_METADATA_JSON_BYTES,
    minBytes: 1,
    label: `Vite package.json "${vitePkgPath}"`,
  });
  if (!vitePkgRead.ok) {
    throw new Error(`Invalid installed Vite package metadata at "${vitePkgPath}": ${vitePkgRead.error}`);
  }
  let rawVitePkg: unknown;
  try {
    rawVitePkg = JSON.parse(STRICT_UTF8_DECODER.decode(vitePkgRead.buffer));
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`Invalid installed Vite package metadata at "${vitePkgPath}": ${msg}`);
  }
  if (!isPlainObject(rawVitePkg)) {
    throw new Error(`Invalid installed Vite package metadata at "${vitePkgPath}".`);
  }
  const vitePkg = rawVitePkg as VitePackageJsonShape;
  const viteVersion =
    typeof vitePkg.version === 'string' && vitePkg.version.trim().length > 0
      ? vitePkg.version.trim()
      : null;
  if (viteVersion === null) {
    throw new Error(`Invalid installed Vite package metadata at "${vitePkgPath}".`);
  }

  return {
    packageName,
    packageVersion,
    phaserVersion,
    viteVersion,
  };
}

export function buildArtifactManifest(
  repoRoot: string,
  outDir: string,
  verification: BuildVerificationResult,
  base: string = './',
  preloadedMeta?: ReleasePackageMetadata,
): BuildManifest {
  const resolvedRepoRoot = resolveSafeRepoRoot(repoRoot);
  if (typeof outDir !== 'string' || outDir.trim().length === 0 || CONTROL_CHARS_RE.test(outDir)) {
    throw new Error(
      `Invalid outDir "${formatUntrustedValue(outDir)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertSafeWindowsPathSegments(outDir, outDir, 'outDir');
  const resolvedOutDir = path.resolve(outDir);
  assertSafeWindowsPathSegments(resolvedOutDir, outDir, 'outDir');
  if (!isPlainObject(verification)) {
    throw new Error(
      `Invalid verification "${formatUntrustedValue(verification)}" (expected BuildVerificationResult with string[] scripts and stylesheets).`,
    );
  }
  const rawScriptsEntries = safeReadDenseArray(
    safeReadProp(verification, 'scripts', 'verification.scripts'),
    'verification.scripts',
  );
  const rawStylesheetsEntries = safeReadDenseArray(
    safeReadProp(verification, 'stylesheets', 'verification.stylesheets'),
    'verification.stylesheets',
  );
  const validatedScripts: string[] = [];
  for (let i = 0; i < rawScriptsEntries.length; i += 1) {
    const scriptItem: unknown = rawScriptsEntries[i];
    if (typeof scriptItem !== 'string') {
      throw new Error(
        `Invalid verification.scripts[${i}] (expected dense string[] without sparse holes).`,
      );
    }
    validatedScripts.push(scriptItem);
  }
  const validatedStylesheets: string[] = [];
  for (let i = 0; i < rawStylesheetsEntries.length; i += 1) {
    const styleItem: unknown = rawStylesheetsEntries[i];
    if (typeof styleItem !== 'string') {
      throw new Error(
        `Invalid verification.stylesheets[${i}] (expected dense string[] without sparse holes).`,
      );
    }
    validatedStylesheets.push(styleItem);
  }
  if (typeof base !== 'string' || base.trim().length === 0 || CONTROL_CHARS_RE.test(base)) {
    throw new Error(
      `Invalid base "${formatUntrustedValue(base)}" (expected non-empty string without NUL or ASCII control characters).`,
    );
  }
  const ancestorCheck = findForbiddenSymlinkAncestor(resolvedOutDir);
  if (ancestorCheck.kind === 'symlink') {
    throw new Error(
      `Build output directory "${resolvedOutDir}" traverses forbidden symlink ancestor "${ancestorCheck.ancestor}".`,
    );
  }
  if (ancestorCheck.kind === 'error') {
    throw new Error(
      `Failed to inspect build output ancestor "${ancestorCheck.ancestor}": ${ancestorCheck.message}`,
    );
  }
  let outDirStat: fs.Stats;
  try {
    outDirStat = fs.lstatSync(resolvedOutDir);
  } catch (err: unknown) {
    const msg = formatUnknownError(err);
    throw new Error(`Build output directory is not accessible "${resolvedOutDir}": ${msg}`);
  }
  if (outDirStat.isSymbolicLink() || !outDirStat.isDirectory()) {
    throw new Error(
      `Refusing to index symlink or non-directory build output "${resolvedOutDir}" (expected a regular directory).`,
    );
  }
  const collectedFiles: CollectedArtifactFile[] = [];
  collectSortedRelativeFiles(resolvedOutDir, resolvedOutDir, collectedFiles);
  collectedFiles.sort((a, b) => compareAscii(a.relPosix, b.relPosix));

  const files: ArtifactFileEntry[] = [];
  let totalRawBytes = 0;
  let totalGzipBytes = 0;
  let jsRawBytes = 0;
  let jsGzipBytes = 0;
  let cssRawBytes = 0;
  let cssGzipBytes = 0;
  let htmlRawBytes = 0;
  let htmlGzipBytes = 0;

  const aggregateHasher = crypto.createHash('sha256');

  for (const { relPosix, stat } of collectedFiles) {
    const absPath = path.join(resolvedOutDir, ...relPosix.split('/'));
    const remainingTotalBytes = MAX_BUILD_MANIFEST_TOTAL_BYTES - totalRawBytes;
    const perFileCap = Math.min(DEFAULT_MAX_ARTIFACT_READ_BYTES, remainingTotalBytes);
    const preSize = Number(stat.size);
    if (!Number.isSafeInteger(preSize) || preSize < 0 || preSize > remainingTotalBytes) {
      throw new Error(
        `Build output directory "${resolvedOutDir}" total payload exceeds safety cap (${MAX_BUILD_MANIFEST_TOTAL_BYTES} B) at "${relPosix}".`,
      );
    }
    const readRes = readRegularFileSafeBounded({
      filePath: absPath,
      maxBytes: perFileCap,
      minBytes: 0,
      label: `Build artifact "${relPosix}"`,
      expectedStat: stat,
    });
    if (!readRes.ok) {
      throw new Error(readRes.error);
    }
    const buf = readRes.buffer;
    const rawBytes = buf.byteLength;
    const decimalKb = bytesToDecimalKb(rawBytes);
    const gzipBytes = zlib.gzipSync(buf, { level: 9 }).byteLength;
    const gzipDecimalKb = bytesToDecimalKb(gzipBytes);
    const sha256 = sha256Hex(buf);
    const kind = classifyArtifactKind(relPosix);

    files.push({
      path: relPosix,
      kind,
      rawBytes,
      decimalKb,
      gzipBytes,
      gzipDecimalKb,
      sha256,
    });

    totalRawBytes += rawBytes;
    totalGzipBytes += gzipBytes;
    if (kind === 'js') {
      jsRawBytes += rawBytes;
      jsGzipBytes += gzipBytes;
    } else if (kind === 'css') {
      cssRawBytes += rawBytes;
      cssGzipBytes += gzipBytes;
    } else if (kind === 'html') {
      htmlRawBytes += rawBytes;
      htmlGzipBytes += gzipBytes;
    }

    aggregateHasher.update(`${relPosix}\0${rawBytes}\0${sha256}\n`, 'utf8');
  }

  const meta = preloadedMeta ?? readReleasePackageMetadata(resolvedRepoRoot);

  return {
    schemaVersion: 1,
    packageName: meta.packageName,
    packageVersion: meta.packageVersion,
    base,
    phaserVersion: meta.phaserVersion,
    viteVersion: meta.viteVersion,
    entry: {
      html: 'index.html',
      scripts: validatedScripts,
      stylesheets: validatedStylesheets,
    },
    totals: {
      fileCount: files.length,
      rawBytes: totalRawBytes,
      decimalKb: bytesToDecimalKb(totalRawBytes),
      gzipBytes: totalGzipBytes,
      gzipDecimalKb: bytesToDecimalKb(totalGzipBytes),
      jsRawBytes,
      jsGzipBytes,
      cssRawBytes,
      cssGzipBytes,
      htmlRawBytes,
      htmlGzipBytes,
    },
    files,
    aggregateSha256: aggregateHasher.digest('hex'),
  };
}

function hasPluginOption(opt: unknown): boolean {
  if (isSafeArray(opt)) {
    return opt.length > 0;
  }
  return opt !== null && typeof opt === 'object';
}

function buildConfigHasBundlerPlugins(buildCfg: unknown): boolean {
  if (!isPlainObject(buildCfg)) {
    return false;
  }
  for (const optKey of ['rolldownOptions', 'rollupOptions'] as const) {
    const bundlerOpts = buildCfg[optKey];
    if (!isPlainObject(bundlerOpts)) {
      continue;
    }
    if (hasPluginOption(bundlerOpts['plugins'])) {
      return true;
    }
    const outOpts = bundlerOpts['output'];
    const outList = isSafeArray(outOpts) ? outOpts : isPlainObject(outOpts) ? [outOpts] : [];
    for (const outItem of outList) {
      if (isPlainObject(outItem) && hasPluginOption(outItem['plugins'])) {
        return true;
      }
    }
  }
  return false;
}

export function configHasCustomPlugins(cfg: UserConfig | Readonly<Record<string, unknown>>): boolean {
  const rawCfgInput: unknown = cfg;
  if (!isPlainObject(rawCfgInput)) {
    return false;
  }
  const rawCfg = rawCfgInput;
  if (hasPluginOption(rawCfg['plugins'])) {
    return true;
  }
  if (buildConfigHasBundlerPlugins(rawCfg['build'])) {
    return true;
  }
  const envs = rawCfg['environments'];
  if (isPlainObject(envs)) {
    for (const envVal of Object.values(envs)) {
      if (!isPlainObject(envVal)) {
        continue;
      }
      if (hasPluginOption(envVal['plugins']) || buildConfigHasBundlerPlugins(envVal['build'])) {
        return true;
      }
    }
  }
  return false;
}

async function prepareReleaseBuildContext(resolvedRepoRoot: string): Promise<PreparedBuildContext> {
  const configFile = path.join(resolvedRepoRoot, 'vite.config.ts');
  if (!fs.existsSync(configFile)) {
    throw new Error(`Missing required Vite config file: "${configFile}".`);
  }

  const metadata = readReleasePackageMetadata(resolvedRepoRoot);
  const { build: viteBuild, loadConfigFromFile } = await loadViteModule();

  const loadedConfig = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    configFile,
    resolvedRepoRoot,
    'silent',
  );
  if (loadedConfig === null) {
    throw new Error(`Failed to load Vite config from "${configFile}".`);
  }

  const rawBase = loadedConfig.config.base;
  const configuredBase =
    rawBase === undefined ? '/' : rawBase === '' ? './' : rawBase;
  const hasCustomPlugins = configHasCustomPlugins(loadedConfig.config);

  return {
    viteBuild,
    configFile,
    loadedUserConfig: loadedConfig.config,
    hasCustomPlugins,
    configuredBase,
    metadata,
  };
}

const DEFAULT_KNOWN_CHUNK_NAMES: readonly string[] = Array.from(
  new Set<string>([
    ...DEFAULT_RELEASE_BUDGETS.requiredChunks,
    ...Object.keys(DEFAULT_RELEASE_BUDGETS.chunkBudgets),
  ]),
).sort((a, b) => b.length - a.length || compareAscii(a, b));

function isValidNonNegativeByteCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function assertValidBudgetCeiling(value: unknown, label: string): number {
  if (!isValidNonNegativeByteCount(value)) {
    throw new Error(`Invalid budget ceiling for "${label}": expected finite number >= 0.`);
  }
  return value;
}

const MAX_BUDGET_CHUNK_ENTRIES = 10_000;

export function snapshotAndValidateReleaseBudgetConfig(budgets: unknown): ReleaseBudgetConfig {
  if (budgets === DEFAULT_RELEASE_BUDGETS) {
    return DEFAULT_RELEASE_BUDGETS;
  }
  if (!isPlainObject(budgets)) {
    throw new Error('Invalid budget ceiling config: budgets must be a plain object.');
  }
  const maxTotalJsRawBytes = assertValidBudgetCeiling(
    safeReadProp(budgets, 'maxTotalJsRawBytes', 'budget ceiling config.maxTotalJsRawBytes'),
    'maxTotalJsRawBytes',
  );
  const maxTotalJsGzipBytes = assertValidBudgetCeiling(
    safeReadProp(budgets, 'maxTotalJsGzipBytes', 'budget ceiling config.maxTotalJsGzipBytes'),
    'maxTotalJsGzipBytes',
  );
  const maxTotalCssRawBytes = assertValidBudgetCeiling(
    safeReadProp(budgets, 'maxTotalCssRawBytes', 'budget ceiling config.maxTotalCssRawBytes'),
    'maxTotalCssRawBytes',
  );
  const maxTotalCssGzipBytes = assertValidBudgetCeiling(
    safeReadProp(budgets, 'maxTotalCssGzipBytes', 'budget ceiling config.maxTotalCssGzipBytes'),
    'maxTotalCssGzipBytes',
  );
  const maxUnknownJsChunkRawBytes = assertValidBudgetCeiling(
    safeReadProp(
      budgets,
      'maxUnknownJsChunkRawBytes',
      'budget ceiling config.maxUnknownJsChunkRawBytes',
    ),
    'maxUnknownJsChunkRawBytes',
  );
  const maxUnknownJsChunkGzipBytes = assertValidBudgetCeiling(
    safeReadProp(
      budgets,
      'maxUnknownJsChunkGzipBytes',
      'budget ceiling config.maxUnknownJsChunkGzipBytes',
    ),
    'maxUnknownJsChunkGzipBytes',
  );

  const rawRequiredChunks = safeReadProp(
    budgets,
    'requiredChunks',
    'budget ceiling config.requiredChunks',
  );
  const requiredChunkEntries = safeReadDenseArray(
    rawRequiredChunks,
    'budget ceiling config.requiredChunks',
    MAX_BUDGET_CHUNK_ENTRIES,
  );
  const requiredChunks: string[] = [];
  for (let i = 0; i < requiredChunkEntries.length; i += 1) {
    const name: unknown = requiredChunkEntries[i];
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error(
        'Invalid budget ceiling config: requiredChunks entries must be non-empty strings.',
      );
    }
    requiredChunks.push(name);
  }

  const rawChunkBudgets = safeReadProp(
    budgets,
    'chunkBudgets',
    'chunk budget config.chunkBudgets',
  );
  if (!isPlainObject(rawChunkBudgets)) {
    throw new Error('Invalid chunk budget config: chunkBudgets must be a plain object.');
  }
  let chunkNames: string[];
  try {
    chunkNames = Object.keys(rawChunkBudgets);
  } catch (err: unknown) {
    throw new Error(
      `Invalid chunk budget config: failed enumerating chunkBudgets keys (${formatUnknownError(err)}).`,
    );
  }
  if (chunkNames.length > MAX_BUDGET_CHUNK_ENTRIES) {
    throw new Error(
      `Invalid chunk budget config: chunkBudgets key count ${chunkNames.length} exceeds limit ${MAX_BUDGET_CHUNK_ENTRIES}.`,
    );
  }
  const chunkBudgets: Record<string, ChunkSizeBudget> = Object.create(null) as Record<
    string,
    ChunkSizeBudget
  >;
  for (const chunkName of chunkNames) {
    if (chunkName.trim().length === 0) {
      throw new Error('Invalid chunk budget config: chunkBudgets keys must be non-empty strings.');
    }
    const entry = safeReadProp(
      rawChunkBudgets,
      chunkName,
      `chunk budget config.chunkBudgets.${chunkName}`,
    );
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid chunk budget for "${chunkName}": expected plain object.`);
    }
    const maxRawBytes = assertValidBudgetCeiling(
      safeReadProp(entry, 'maxRawBytes', `chunk budget config.chunkBudgets.${chunkName}.maxRawBytes`),
      `chunkBudgets.${chunkName}.maxRawBytes`,
    );
    const maxGzipBytes = assertValidBudgetCeiling(
      safeReadProp(
        entry,
        'maxGzipBytes',
        `chunk budget config.chunkBudgets.${chunkName}.maxGzipBytes`,
      ),
      `chunkBudgets.${chunkName}.maxGzipBytes`,
    );
    chunkBudgets[chunkName] = { maxRawBytes, maxGzipBytes };
  }

  return {
    maxTotalJsRawBytes,
    maxTotalJsGzipBytes,
    maxTotalCssRawBytes,
    maxTotalCssGzipBytes,
    maxUnknownJsChunkRawBytes,
    maxUnknownJsChunkGzipBytes,
    requiredChunks,
    chunkBudgets,
  };
}

const KEBAB_VERSION_TAIL_RE =
  /^(?:[a-z]{2,}|v?\d{1,2}|\d[a-z])(?:-(?:[a-z]{2,}|v?\d{1,2}|\d[a-z]))+$/;

function isLikelyEightCharBase64UrlHash(candidate: string): boolean {
  if (!/^[A-Za-z0-9_-]{8}$/.test(candidate)) {
    return false;
  }
  // Uppercase letters and underscores never appear in lowercase kebab version tails
  // (e.g. -worker-2, -v2-debug, -level-10, -v2-dbg-1), so any 8-char base64url candidate
  // containing [A-Z_] is unambiguously a Vite/Rolldown content hash even with hyphens.
  if (/[A-Z_]/.test(candidate)) {
    return true;
  }
  if (candidate.includes('-')) {
    if (KEBAB_VERSION_TAIL_RE.test(candidate)) {
      return false;
    }
    return /^(?=(?:.*[0-9]){2})[a-z0-9-]{8}$/.test(candidate);
  }
  return /[0-9]/.test(candidate);
}

export function extractChunkNameFromPathWithSortedKnown(
  relPosixPath: string,
  sortedKnown: readonly string[],
): string | null {
  const normalized = normalizeLeadingDotSlash(relPosixPath);
  if (!normalized.startsWith('assets/')) {
    return null;
  }
  const rest = normalized.slice('assets/'.length);
  if (rest.includes('/')) {
    return null;
  }
  const extMatch = /\.(?:[cm]?js)$/i.exec(rest);
  if (extMatch === null) {
    return null;
  }
  const stem = rest.slice(0, rest.length - extMatch[0].length);
  if (stem.length === 0) {
    return null;
  }

  // Match known logical chunk names longest-first so hyphenated unhashed or realistic hashed names
  // (e.g. vendor-phaser.js, sim-core-123.js, ui-hud-a1b2c3.js) never truncate at an inner hyphen,
  // while refusing short version suffixes (-v2, -2d, -1), kebab version tails (-worker-2, -v2-debug),
  // and plain hex-letter words (-facade, -fade, -feed) from impersonating a known chunk prefix.
  let longestMatchedKnownLen = 0;
  for (const knownName of sortedKnown) {
    if (stem === knownName) {
      return knownName;
    }
    if (stem.startsWith(`${knownName}-`)) {
      if (knownName.length > longestMatchedKnownLen) {
        longestMatchedKnownLen = knownName.length;
      }
      const suffix = stem.slice(knownName.length + 1);
      if (
        isLikelyEightCharBase64UrlHash(suffix) ||
        /^(?:\d{3,}|(?=[A-Za-z0-9_]*\d)[A-Za-z0-9_]{4,})$/.test(suffix) ||
        /^[0-9a-fA-F]{8,}$/.test(suffix)
      ) {
        return knownName;
      }
      // sortedKnown is deduplicated and sorted longest-first: stop here so no shorter
      // known prefix can slice inside this longer matched known chunk name.
      break;
    }
  }

  // Vite/Rolldown default content hash is 8 base64url chars (which may include '-').
  // Never slice inside an already-matched known chunk prefix, and reject kebab version tails.
  if (stem.length > 9 && stem[stem.length - 9] === '-') {
    const prefix = stem.slice(0, stem.length - 9);
    const tail = stem.slice(stem.length - 8);
    if (prefix.length >= longestMatchedKnownLen && isLikelyEightCharBase64UrlHash(tail)) {
      return prefix;
    }
  }
  // Fallback for synthetic or custom non-8-char hashes: require >=3 pure digits or >=4 alphanumeric chars
  // containing at least one digit so short version/level suffixes (-1, -2, -v2, -2d) are preserved verbatim.
  const digitHashMatch = /^(.+)-(?:\d{3,}|(?=[A-Za-z0-9_]*\d)[A-Za-z0-9_]{4,})$/.exec(stem);
  if (
    digitHashMatch?.[1] !== undefined &&
    digitHashMatch[1].length > 0 &&
    digitHashMatch[1].length >= longestMatchedKnownLen
  ) {
    return digitHashMatch[1];
  }
  return stem;
}

export function extractChunkNameFromPath(
  relPosixPath: string,
  knownChunkNames: Iterable<string> = DEFAULT_KNOWN_CHUNK_NAMES,
): string | null {
  const sortedKnown =
    knownChunkNames === DEFAULT_KNOWN_CHUNK_NAMES
      ? DEFAULT_KNOWN_CHUNK_NAMES
      : Array.from(new Set(knownChunkNames))
          .filter((name) => name.length > 0)
          .sort((a, b) => b.length - a.length || compareAscii(a, b));
  return extractChunkNameFromPathWithSortedKnown(relPosixPath, sortedKnown);
}

interface AggregatedLogicalChunk {
  rawBytes: number;
  gzipBytes: number;
  readonly paths: string[];
  hasInvalidRaw: boolean;
  hasInvalidGzip: boolean;
}

export function evaluateBuildBudgets(
  manifest: BuildManifest,
  budgets: ReleaseBudgetConfig = DEFAULT_RELEASE_BUDGETS,
): BuildBudgetEvaluation {
  const safeBudgets = snapshotAndValidateReleaseBudgetConfig(budgets);
  const rawManifest: unknown = manifest;
  if (!isPlainObject(rawManifest)) {
    throw new Error('Invalid build manifest: expected a plain object.');
  }
  const rawFiles: unknown = safeReadProp(rawManifest, 'files', 'build manifest.files');
  const rawFilesEntries = safeReadDenseArray(rawFiles, 'build manifest.files');
  const rawTotals: unknown = safeReadProp(rawManifest, 'totals', 'build manifest.totals');
  if (!isPlainObject(rawTotals)) {
    throw new Error('Invalid build manifest: manifest.totals must be a plain object.');
  }

  const snapshottedFiles: Array<{
    readonly path: string;
    readonly kind: unknown;
    readonly rawBytes: unknown;
    readonly gzipBytes: unknown;
  }> = [];
  for (let idx = 0; idx < rawFilesEntries.length; idx += 1) {
    const rawFile: unknown = rawFilesEntries[idx];
    if (!isPlainObject(rawFile)) {
      throw new Error(
        `Invalid build manifest: manifest.files[${idx}] must be a plain object with a non-empty string path.`,
      );
    }
    const filePath: unknown = safeReadProp(rawFile, 'path', `build manifest.files[${idx}].path`);
    if (typeof filePath !== 'string' || filePath.trim().length === 0) {
      throw new Error(
        `Invalid build manifest: manifest.files[${idx}] must be a plain object with a non-empty string path.`,
      );
    }
    snapshottedFiles.push({
      path: filePath,
      kind: safeReadProp(rawFile, 'kind', `build manifest.files[${idx}].kind`),
      rawBytes: safeReadProp(rawFile, 'rawBytes', `build manifest.files[${idx}].rawBytes`),
      gzipBytes: safeReadProp(rawFile, 'gzipBytes', `build manifest.files[${idx}].gzipBytes`),
    });
  }

  const totalJsRawManifest = safeReadProp(rawTotals, 'jsRawBytes', 'build manifest.totals.jsRawBytes');
  const totalJsGzipManifest = safeReadProp(rawTotals, 'jsGzipBytes', 'build manifest.totals.jsGzipBytes');
  const totalCssRawManifest = safeReadProp(rawTotals, 'cssRawBytes', 'build manifest.totals.cssRawBytes');
  const totalCssGzipManifest = safeReadProp(rawTotals, 'cssGzipBytes', 'build manifest.totals.cssGzipBytes');

  const violations: BuildBudgetViolation[] = [];
  const seenChunks = new Set<string>();
  const seenFilePaths = new Set<string>();
  const logicalChunks = new Map<string, AggregatedLogicalChunk>();
  const knownChunkNames =
    safeBudgets === DEFAULT_RELEASE_BUDGETS
      ? DEFAULT_KNOWN_CHUNK_NAMES
      : Array.from(
          new Set<string>([
            ...safeBudgets.requiredChunks,
            ...Object.keys(safeBudgets.chunkBudgets),
          ]),
        )
          .filter((name) => name.length > 0)
          .sort((a, b) => b.length - a.length || compareAscii(a, b));

  const unknownJsBudget: ChunkSizeBudget = {
    maxRawBytes: safeBudgets.maxUnknownJsChunkRawBytes,
    maxGzipBytes: safeBudgets.maxUnknownJsChunkGzipBytes,
  };

  let evaluatedChunkCount = 0;
  let filesJsRawBytes = 0;
  let filesJsGzipBytes = 0;
  let filesCssRawBytes = 0;
  let filesCssGzipBytes = 0;

  for (const file of snapshottedFiles) {
    const normalizedPath = normalizeLeadingDotSlash(file.path);
    if (seenFilePaths.has(normalizedPath)) {
      violations.push({
        scope: 'chunk',
        target: normalizedPath,
        metric: 'presence',
        actual: 2,
        limit: 1,
        message: `Duplicate file entry "${file.path}" (normalized: "${normalizedPath}") encountered during budget evaluation.`,
      });
    } else {
      seenFilePaths.add(normalizedPath);
    }

    const rawValid = isValidNonNegativeByteCount(file.rawBytes);
    const gzipValid = isValidNonNegativeByteCount(file.gzipBytes);
    const rawNum = rawValid ? file.rawBytes : 0;
    const gzipNum = gzipValid ? file.gzipBytes : 0;

    if (file.kind === 'css') {
      if (rawValid) {
        filesCssRawBytes += rawNum;
      } else {
        violations.push({
          scope: 'total-css',
          target: file.path,
          metric: 'rawBytes',
          actual: file.rawBytes as number,
          limit: safeBudgets.maxTotalCssRawBytes,
          message: `CSS artifact "${file.path}" has invalid rawBytes value (${formatUntrustedValue(file.rawBytes)}).`,
        });
      }
      if (gzipValid) {
        filesCssGzipBytes += gzipNum;
      } else {
        violations.push({
          scope: 'total-css',
          target: file.path,
          metric: 'gzipBytes',
          actual: file.gzipBytes as number,
          limit: safeBudgets.maxTotalCssGzipBytes,
          message: `CSS artifact "${file.path}" has invalid gzipBytes value (${formatUntrustedValue(file.gzipBytes)}).`,
        });
      }
      continue;
    }

    if (file.kind !== 'js') {
      continue;
    }

    evaluatedChunkCount += 1;
    if (rawValid) {
      filesJsRawBytes += rawNum;
    }
    if (gzipValid) {
      filesJsGzipBytes += gzipNum;
    }

    const chunkName = extractChunkNameFromPathWithSortedKnown(normalizedPath, knownChunkNames);
    if (chunkName === null) {
      // Non-assets/ or nested-assets/ JS files still enforce unknown-chunk ceilings without satisfying requiredChunks.
      if (!rawValid) {
        violations.push({
          scope: 'chunk',
          target: file.path,
          metric: 'rawBytes',
          actual: file.rawBytes as number,
          limit: unknownJsBudget.maxRawBytes,
          message: `JS artifact "${file.path}" has invalid rawBytes value (${formatUntrustedValue(file.rawBytes)}).`,
        });
      } else if (rawNum > unknownJsBudget.maxRawBytes) {
        violations.push({
          scope: 'chunk',
          target: file.path,
          metric: 'rawBytes',
          actual: rawNum,
          limit: unknownJsBudget.maxRawBytes,
          message: `Unknown JS artifact "${file.path}" raw size ${rawNum} B (${bytesToDecimalKb(rawNum).toFixed(2)} kB) exceeds budget ${unknownJsBudget.maxRawBytes} B (${bytesToDecimalKb(unknownJsBudget.maxRawBytes).toFixed(2)} kB).`,
        });
      }
      if (!gzipValid) {
        violations.push({
          scope: 'chunk',
          target: file.path,
          metric: 'gzipBytes',
          actual: file.gzipBytes as number,
          limit: unknownJsBudget.maxGzipBytes,
          message: `JS artifact "${file.path}" has invalid gzipBytes value (${formatUntrustedValue(file.gzipBytes)}).`,
        });
      } else if (gzipNum > unknownJsBudget.maxGzipBytes) {
        violations.push({
          scope: 'chunk',
          target: file.path,
          metric: 'gzipBytes',
          actual: gzipNum,
          limit: unknownJsBudget.maxGzipBytes,
          message: `Unknown JS artifact "${file.path}" gzip9 size ${gzipNum} B (${bytesToDecimalKb(gzipNum).toFixed(2)} kB) exceeds budget ${unknownJsBudget.maxGzipBytes} B (${bytesToDecimalKb(unknownJsBudget.maxGzipBytes).toFixed(2)} kB).`,
        });
      }
      continue;
    }

    seenChunks.add(chunkName);
    const existing = logicalChunks.get(chunkName);
    const chunkBudget: ChunkSizeBudget = hasOwn(safeBudgets.chunkBudgets, chunkName)
      ? (safeBudgets.chunkBudgets[chunkName] as ChunkSizeBudget)
      : unknownJsBudget;

    if (!rawValid) {
      violations.push({
        scope: 'chunk',
        target: chunkName,
        metric: 'rawBytes',
        actual: file.rawBytes as number,
        limit: chunkBudget.maxRawBytes,
        message: `JS chunk "${chunkName}" (${file.path}) has invalid rawBytes value (${formatUntrustedValue(file.rawBytes)}).`,
      });
    }
    if (!gzipValid) {
      violations.push({
        scope: 'chunk',
        target: chunkName,
        metric: 'gzipBytes',
        actual: file.gzipBytes as number,
        limit: chunkBudget.maxGzipBytes,
        message: `JS chunk "${chunkName}" (${file.path}) has invalid gzipBytes value (${formatUntrustedValue(file.gzipBytes)}).`,
      });
    }

    if (existing === undefined) {
      logicalChunks.set(chunkName, {
        rawBytes: rawNum,
        gzipBytes: gzipNum,
        paths: [file.path],
        hasInvalidRaw: !rawValid,
        hasInvalidGzip: !gzipValid,
      });
    } else {
      if (rawValid) {
        existing.rawBytes += rawNum;
      } else {
        existing.hasInvalidRaw = true;
      }
      if (gzipValid) {
        existing.gzipBytes += gzipNum;
      } else {
        existing.hasInvalidGzip = true;
      }
      existing.paths.push(file.path);
    }
  }

  for (const chunkName of Array.from(logicalChunks.keys()).sort(compareAscii)) {
    const agg = logicalChunks.get(chunkName);
    if (agg === undefined) {
      continue;
    }
    const chunkBudget: ChunkSizeBudget = hasOwn(safeBudgets.chunkBudgets, chunkName)
      ? (safeBudgets.chunkBudgets[chunkName] as ChunkSizeBudget)
      : unknownJsBudget;
    const pathsLabel = agg.paths.join(', ');

    if (!agg.hasInvalidRaw && agg.rawBytes > chunkBudget.maxRawBytes) {
      violations.push({
        scope: 'chunk',
        target: chunkName,
        metric: 'rawBytes',
        actual: agg.rawBytes,
        limit: chunkBudget.maxRawBytes,
        message: `JS chunk "${chunkName}" (${pathsLabel}) raw size ${agg.rawBytes} B (${bytesToDecimalKb(agg.rawBytes).toFixed(2)} kB) exceeds budget ${chunkBudget.maxRawBytes} B (${bytesToDecimalKb(chunkBudget.maxRawBytes).toFixed(2)} kB).`,
      });
    }
    if (!agg.hasInvalidGzip && agg.gzipBytes > chunkBudget.maxGzipBytes) {
      violations.push({
        scope: 'chunk',
        target: chunkName,
        metric: 'gzipBytes',
        actual: agg.gzipBytes,
        limit: chunkBudget.maxGzipBytes,
        message: `JS chunk "${chunkName}" (${pathsLabel}) gzip9 size ${agg.gzipBytes} B (${bytesToDecimalKb(agg.gzipBytes).toFixed(2)} kB) exceeds budget ${chunkBudget.maxGzipBytes} B (${bytesToDecimalKb(chunkBudget.maxGzipBytes).toFixed(2)} kB).`,
      });
    }
  }

  for (const requiredChunk of safeBudgets.requiredChunks) {
    if (!seenChunks.has(requiredChunk)) {
      violations.push({
        scope: 'required-chunk',
        target: requiredChunk,
        metric: 'presence',
        actual: 0,
        limit: 1,
        message: `Required split JS chunk "${requiredChunk}" is missing from build output.`,
      });
    }
  }

  const checkAggregateTotal = (
    scope: 'total-js' | 'total-css',
    metric: 'rawBytes' | 'gzipBytes',
    label: string,
    manifestTotal: unknown,
    filesSum: number,
    limit: number,
  ): void => {
    if (!isValidNonNegativeByteCount(manifestTotal)) {
      violations.push({
        scope,
        target: scope,
        metric,
        actual: manifestTotal as number,
        limit,
        message: `${label} has invalid manifest total (${formatUntrustedValue(manifestTotal)}).`,
      });
      return;
    }
    const effectiveTotal = Math.max(filesSum, manifestTotal);
    if (effectiveTotal > limit) {
      violations.push({
        scope,
        target: scope,
        metric,
        actual: effectiveTotal,
        limit,
        message: `${label} ${effectiveTotal} B (${bytesToDecimalKb(effectiveTotal).toFixed(2)} kB) exceeds budget ${limit} B (${bytesToDecimalKb(limit).toFixed(2)} kB).`,
      });
    }
  };

  checkAggregateTotal(
    'total-js',
    'rawBytes',
    'Total JS raw size',
    totalJsRawManifest,
    filesJsRawBytes,
    safeBudgets.maxTotalJsRawBytes,
  );
  checkAggregateTotal(
    'total-js',
    'gzipBytes',
    'Total JS gzip9 size',
    totalJsGzipManifest,
    filesJsGzipBytes,
    safeBudgets.maxTotalJsGzipBytes,
  );
  checkAggregateTotal(
    'total-css',
    'rawBytes',
    'Total CSS raw size',
    totalCssRawManifest,
    filesCssRawBytes,
    safeBudgets.maxTotalCssRawBytes,
  );
  checkAggregateTotal(
    'total-css',
    'gzipBytes',
    'Total CSS gzip9 size',
    totalCssGzipManifest,
    filesCssGzipBytes,
    safeBudgets.maxTotalCssGzipBytes,
  );

  return {
    ok: violations.length === 0,
    evaluatedChunkCount,
    violations,
  };
}

export interface BudgetUtilizationCeilingViolation {
  readonly scope: 'total' | 'chunk';
  readonly target: string;
  readonly metric: 'raw' | 'gzip';
  readonly actualBytes: number;
  readonly limitBytes: number;
  readonly utilizationPct: number | null;
  readonly message: string;
}

export interface BudgetUtilizationCeilingEvaluation {
  readonly ok: boolean;
  readonly maxBudgetPct: number;
  readonly evaluatedEntryCount: number;
  readonly peakUtilizationPct: number | null;
  readonly violations: readonly BudgetUtilizationCeilingViolation[];
}

export function parseMaxBudgetPct(
  raw: unknown,
  flag = '--max-budget-pct',
  allowString = true,
): number {
  let num: number;
  if (typeof raw === 'number') {
    num = raw;
  } else if (allowString && typeof raw === 'string') {
    if (
      /[\x00-\x1f\x7f]/.test(raw) ||
      raw.trim() !== raw ||
      !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)
    ) {
      throw new Error(`Invalid ${flag} "${raw}" (expected finite number in (0, 100]).`);
    }
    num = Number(raw);
  } else {
    throw new Error(
      `Invalid ${flag} "${formatUntrustedValue(raw)}" (expected finite number in (0, 100]).`,
    );
  }
  if (!Number.isFinite(num) || num <= 0 || num > 100) {
    throw new Error(
      `Invalid ${flag} "${formatUntrustedValue(raw)}" (expected finite number in (0, 100]).`,
    );
  }
  return Object.is(num, -0) ? 0 : num;
}

function parseExactDecimalForBudgetPct(
  value: number,
): { readonly digits: bigint; readonly scale: number } {
  const s = String(value).toLowerCase();
  const [mantissaPart, expPart] = s.split('e');
  const exp = expPart !== undefined ? Number.parseInt(expPart, 10) : 0;
  const dotIdx = mantissaPart!.indexOf('.');
  const fracLen = dotIdx >= 0 ? mantissaPart!.length - dotIdx - 1 : 0;
  const digitsStr =
    (dotIdx >= 0 ? mantissaPart!.replace('.', '') : mantissaPart!).replace(/^0+/, '') || '0';
  const totalShift = exp - fracLen;
  if (totalShift >= 0) {
    return { digits: BigInt(digitsStr) * 10n ** BigInt(totalShift), scale: 0 };
  }
  return { digits: BigInt(digitsStr), scale: -totalShift };
}

export function exceedsBudgetPct(actual: number, limit: number, maxBudgetPct: number): boolean {
  if (!Number.isFinite(actual) || !Number.isFinite(limit) || !Number.isFinite(maxBudgetPct)) {
    return true;
  }
  if (actual < 0) {
    return false;
  }
  if (limit <= 0) {
    return actual > 0;
  }
  const a = parseExactDecimalForBudgetPct(actual);
  const l = parseExactDecimalForBudgetPct(limit);
  const p = parseExactDecimalForBudgetPct(maxBudgetPct);
  const lhs = a.digits * 100n * 10n ** BigInt(l.scale + p.scale);
  const rhs = l.digits * p.digits * 10n ** BigInt(a.scale);
  return lhs > rhs;
}

function computeBudgetUtilPct(actual: number, limit: number): number | null {
  if (limit <= 0) {
    return actual === 0 ? 0 : null;
  }
  const ratio = actual / limit;
  if (!Number.isFinite(ratio)) {
    return null;
  }
  const pct = ratio * 100;
  if (!Number.isFinite(pct)) {
    return null;
  }
  const scaled = Math.round(pct * 100) / 100;
  const result = Number.isFinite(scaled) ? scaled : pct;
  return Object.is(result, -0) ? 0 : result;
}

function formatExceededBudgetUtilPct(
  actual: number,
  limit: number,
  roundedPct: number | null,
  thresholdPct: number,
): { readonly numericPct: number | null; readonly label: string } {
  if (roundedPct === null) {
    return { numericPct: null, label: '∞%' };
  }
  if (roundedPct > thresholdPct) {
    return { numericPct: roundedPct, label: `${roundedPct.toFixed(2)}%` };
  }
  const exactPct = limit > 0 ? (actual / limit) * 100 : Number.POSITIVE_INFINITY;
  if (Number.isFinite(exactPct) && exactPct > thresholdPct) {
    for (let digits = 3; digits <= 6; digits += 1) {
      const candidate = Number(exactPct.toFixed(digits));
      if (candidate > thresholdPct) {
        return { numericPct: candidate, label: `${exactPct.toFixed(digits)}%` };
      }
    }
    return { numericPct: exactPct, label: `>${thresholdPct}%` };
  }
  return { numericPct: roundedPct, label: `>${thresholdPct}%` };
}

function resolvePassingBudgetUtilPct(
  actual: number,
  limit: number,
  roundedPct: number | null,
  thresholdPct: number,
): number | null {
  if (roundedPct === null || roundedPct <= thresholdPct) {
    return roundedPct;
  }
  const exactPct = limit > 0 ? (actual / limit) * 100 : 0;
  if (Number.isFinite(exactPct)) {
    for (let digits = 3; digits <= 6; digits += 1) {
      const candidate = Number(exactPct.toFixed(digits));
      if (candidate <= thresholdPct) {
        return Object.is(candidate, -0) ? 0 : candidate;
      }
    }
    const floored = Math.floor(exactPct * 1_000_000) / 1_000_000;
    if (Number.isFinite(floored) && floored <= thresholdPct) {
      return Object.is(floored, -0) ? 0 : floored;
    }
    return Math.min(exactPct, thresholdPct);
  }
  return thresholdPct;
}

export function evaluateBudgetUtilizationCeiling(
  manifest: BuildManifest,
  maxBudgetPct: number,
  budgets: ReleaseBudgetConfig = DEFAULT_RELEASE_BUDGETS,
): BudgetUtilizationCeilingEvaluation {
  const validatedPct = parseMaxBudgetPct(maxBudgetPct, 'maxBudgetPct', false);
  const safeBudgets = snapshotAndValidateReleaseBudgetConfig(budgets);
  const rawManifest: unknown = manifest;
  if (!isPlainObject(rawManifest)) {
    throw new Error('Invalid build manifest: expected a plain object.');
  }
  const rawFiles = safeReadDenseArray(
    safeReadProp(rawManifest, 'files', 'build manifest.files'),
    'build manifest.files',
  );
  const rawTotals = safeReadProp(rawManifest, 'totals', 'build manifest.totals');
  if (!isPlainObject(rawTotals)) {
    throw new Error('Invalid build manifest: manifest.totals must be a plain object.');
  }

  const totalJsRawManifest = safeReadProp(rawTotals, 'jsRawBytes', 'build manifest.totals.jsRawBytes');
  const totalJsGzipManifest = safeReadProp(rawTotals, 'jsGzipBytes', 'build manifest.totals.jsGzipBytes');
  const totalCssRawManifest = safeReadProp(rawTotals, 'cssRawBytes', 'build manifest.totals.cssRawBytes');
  const totalCssGzipManifest = safeReadProp(rawTotals, 'cssGzipBytes', 'build manifest.totals.cssGzipBytes');

  const knownChunkNames =
    safeBudgets === DEFAULT_RELEASE_BUDGETS
      ? DEFAULT_KNOWN_CHUNK_NAMES
      : Array.from(
          new Set<string>([
            ...safeBudgets.requiredChunks,
            ...Object.keys(safeBudgets.chunkBudgets),
          ]),
        )
          .filter((name) => name.length > 0)
          .sort((a, b) => b.length - a.length || compareAscii(a, b));

  const unknownJsBudget: ChunkSizeBudget = {
    maxRawBytes: safeBudgets.maxUnknownJsChunkRawBytes,
    maxGzipBytes: safeBudgets.maxUnknownJsChunkGzipBytes,
  };

  const seenPaths = new Set<string>();
  const chunkTotals = new Map<
    string,
    {
      readonly groupKey: string;
      readonly target: string;
      rawBytes: number;
      gzipBytes: number;
      readonly budget: ChunkSizeBudget;
    }
  >();
  let filesJsRawBytes = 0;
  let filesJsGzipBytes = 0;
  let filesCssRawBytes = 0;
  let filesCssGzipBytes = 0;

  const addFiniteBytes = (acc: number, delta: number, label: string): number => {
    const next = acc + delta;
    if (!Number.isFinite(next)) {
      throw new Error(
        `Invalid build manifest: byte count sum overflow while accumulating ${label}.`,
      );
    }
    return Object.is(next, -0) ? 0 : next;
  };

  for (let i = 0; i < rawFiles.length; i += 1) {
    const rawFile = rawFiles[i];
    if (!isPlainObject(rawFile)) {
      throw new Error(
        `Invalid build manifest: manifest.files[${i}] must be a plain object with a non-empty string path.`,
      );
    }
    const filePath = safeReadProp(rawFile, 'path', `build manifest.files[${i}].path`);
    if (typeof filePath !== 'string' || filePath.trim().length === 0) {
      throw new Error(
        `Invalid build manifest: manifest.files[${i}] must be a plain object with a non-empty string path.`,
      );
    }
    const normalizedPath = normalizeLeadingDotSlash(filePath);
    if (seenPaths.has(normalizedPath)) {
      throw new Error(
        `Invalid build manifest: duplicate artifact path "${normalizedPath}" in manifest.files.`,
      );
    }
    seenPaths.add(normalizedPath);

    const kind = safeReadProp(rawFile, 'kind', `build manifest.files[${i}].kind`);
    const rawBytes = safeReadProp(rawFile, 'rawBytes', `build manifest.files[${i}].rawBytes`);
    const gzipBytes = safeReadProp(rawFile, 'gzipBytes', `build manifest.files[${i}].gzipBytes`);
    const isJsFile = kind === 'js';
    const isCssFile = kind === 'css';
    if (!isJsFile && !isCssFile) {
      continue;
    }
    if (!isValidNonNegativeByteCount(rawBytes)) {
      throw new Error(
        `Invalid build manifest: manifest.files[${i}].rawBytes (${formatUntrustedValue(rawBytes)}) must be a finite non-negative byte count.`,
      );
    }
    if (!isValidNonNegativeByteCount(gzipBytes)) {
      throw new Error(
        `Invalid build manifest: manifest.files[${i}].gzipBytes (${formatUntrustedValue(gzipBytes)}) must be a finite non-negative byte count.`,
      );
    }
    if (isCssFile) {
      filesCssRawBytes = addFiniteBytes(filesCssRawBytes, rawBytes, 'filesCssRawBytes');
      filesCssGzipBytes = addFiniteBytes(filesCssGzipBytes, gzipBytes, 'filesCssGzipBytes');
      continue;
    }

    filesJsRawBytes = addFiniteBytes(filesJsRawBytes, rawBytes, 'filesJsRawBytes');
    filesJsGzipBytes = addFiniteBytes(filesJsGzipBytes, gzipBytes, 'filesJsGzipBytes');

    const extracted = extractChunkNameFromPathWithSortedKnown(normalizedPath, knownChunkNames);
    const groupKey = extracted !== null ? `chunk:${extracted}` : `file:${normalizedPath}`;
    const target = extracted !== null ? extracted : normalizedPath;
    const budget: ChunkSizeBudget =
      extracted !== null && hasOwn(safeBudgets.chunkBudgets, extracted)
        ? (safeBudgets.chunkBudgets[extracted] as ChunkSizeBudget)
        : unknownJsBudget;
    const existing = chunkTotals.get(groupKey);
    if (existing === undefined) {
      chunkTotals.set(groupKey, { groupKey, target, rawBytes, gzipBytes, budget });
    } else {
      existing.rawBytes = addFiniteBytes(existing.rawBytes, rawBytes, `chunk "${target}" rawBytes`);
      existing.gzipBytes = addFiniteBytes(existing.gzipBytes, gzipBytes, `chunk "${target}" gzipBytes`);
    }
  }

  const violations: BudgetUtilizationCeilingViolation[] = [];
  let evaluatedEntryCount = 0;
  let peakRatio = 0;
  let peakUtilizationPct: number | null = 0;
  let sawUnboundedRatio = false;

  const inspectMetric = (
    scope: 'total' | 'chunk',
    target: string,
    metric: 'raw' | 'gzip',
    actualBytes: number,
    limitBytes: number,
  ): void => {
    evaluatedEntryCount += 1;
    const baseUtilPct = computeBudgetUtilPct(actualBytes, limitBytes);
    const exceeded = exceedsBudgetPct(actualBytes, limitBytes, validatedPct);
    const exceededFmt = exceeded
      ? formatExceededBudgetUtilPct(actualBytes, limitBytes, baseUtilPct, validatedPct)
      : null;
    const reportedUtilPct =
      exceededFmt !== null
        ? exceededFmt.numericPct
        : resolvePassingBudgetUtilPct(actualBytes, limitBytes, baseUtilPct, validatedPct);

    if (reportedUtilPct === null) {
      sawUnboundedRatio = true;
      peakUtilizationPct = null;
    } else if (!sawUnboundedRatio) {
      const ratio = limitBytes > 0 ? actualBytes / limitBytes : 0;
      if (
        ratio > peakRatio ||
        (ratio === peakRatio && peakUtilizationPct !== null && reportedUtilPct > peakUtilizationPct)
      ) {
        peakRatio = ratio;
        peakUtilizationPct = reportedUtilPct;
      }
    }
    if (exceeded && exceededFmt !== null) {
      const actualDecimalKb = bytesToDecimalKb(actualBytes);
      const limitDecimalKb = bytesToDecimalKb(limitBytes);
      const needsExtraKbPrecision =
        (baseUtilPct !== null && baseUtilPct <= validatedPct) ||
        !exceedsBudgetPct(actualDecimalKb, limitDecimalKb, validatedPct);
      const actualKbLabel =
        needsExtraKbPrecision && actualBytes % 10 !== 0
          ? (actualBytes / 1000).toFixed(3)
          : actualDecimalKb.toFixed(2);
      const limitKbLabel =
        needsExtraKbPrecision && limitBytes % 10 !== 0
          ? (limitBytes / 1000).toFixed(3)
          : limitDecimalKb.toFixed(2);
      violations.push({
        scope,
        target,
        metric,
        actualBytes,
        limitBytes,
        utilizationPct: reportedUtilPct,
        message: `${scope === 'total' ? `Total ${target}` : `Chunk "${target}"`} ${metric} utilization ${exceededFmt.label} (${actualKbLabel} / ${limitKbLabel} kB) exceeds --max-budget-pct ${validatedPct}%.`,
      });
    }
  };

  const resolveEffectiveTotal = (manifestVal: unknown, filesSum: number, label: string): number => {
    if (!isValidNonNegativeByteCount(manifestVal)) {
      throw new Error(
        `Invalid build manifest: totals.${label} (${formatUntrustedValue(manifestVal)}) must be a finite non-negative byte count.`,
      );
    }
    return Math.max(filesSum, manifestVal);
  };

  inspectMetric(
    'total',
    'JS',
    'raw',
    resolveEffectiveTotal(totalJsRawManifest, filesJsRawBytes, 'jsRawBytes'),
    safeBudgets.maxTotalJsRawBytes,
  );
  inspectMetric(
    'total',
    'JS',
    'gzip',
    resolveEffectiveTotal(totalJsGzipManifest, filesJsGzipBytes, 'jsGzipBytes'),
    safeBudgets.maxTotalJsGzipBytes,
  );
  inspectMetric(
    'total',
    'CSS',
    'raw',
    resolveEffectiveTotal(totalCssRawManifest, filesCssRawBytes, 'cssRawBytes'),
    safeBudgets.maxTotalCssRawBytes,
  );
  inspectMetric(
    'total',
    'CSS',
    'gzip',
    resolveEffectiveTotal(totalCssGzipManifest, filesCssGzipBytes, 'cssGzipBytes'),
    safeBudgets.maxTotalCssGzipBytes,
  );

  const sortedChunks = Array.from(chunkTotals.values()).sort(
    (a, b) => compareAscii(a.target, b.target) || compareAscii(a.groupKey, b.groupKey),
  );
  for (const entry of sortedChunks) {
    inspectMetric('chunk', entry.target, 'raw', entry.rawBytes, entry.budget.maxRawBytes);
    inspectMetric('chunk', entry.target, 'gzip', entry.gzipBytes, entry.budget.maxGzipBytes);
  }

  return {
    ok: violations.length === 0,
    maxBudgetPct: validatedPct,
    evaluatedEntryCount,
    peakUtilizationPct,
    violations,
  };
}

function assertBuildNotAborted(signal: AbortSignal | undefined, stage: string): void {
  if (signal?.aborted) {
    throw new Error(`Release build aborted by signal (${stage}).`);
  }
}

async function executeSingleCleanBuildPass(
  resolvedRepoRoot: string,
  safeOutDir: string,
  ctx: PreparedBuildContext,
  signal?: AbortSignal,
): Promise<ReleaseBuildPassResult> {
  assertBuildNotAborted(signal, 'before clean outDir');
  fs.rmSync(safeOutDir, { recursive: true, force: true });
  fs.mkdirSync(safeOutDir, { recursive: true });

  const startMs = performance.now();
  let resolvedBase = ctx.configuredBase;
  const captureBasePlugin = {
    name: 'nightcodex-capture-resolved-base',
    configResolved(resolved: { readonly base?: string }): void {
      if (typeof resolved.base === 'string' && resolved.base.length > 0) {
        resolvedBase = resolved.base;
      }
    },
  };
  const existingPlugins = ctx.loadedUserConfig.plugins;
  const mergedPlugins =
    existingPlugins === undefined
      ? [captureBasePlugin]
      : isSafeArray(existingPlugins)
        ? [...existingPlugins, captureBasePlugin]
        : [existingPlugins, captureBasePlugin];

  // Each build pass receives a freshly-loaded ctx (Pass 2 reloads vite.config.ts independently),
  // so passing configFile: false guarantees vite.config.ts executes exactly ONCE per pass even
  // when custom plugins are configured while preserving every plugin hook and resolved base.
  await ctx.viteBuild({
    ...ctx.loadedUserConfig,
    root: resolvedRepoRoot,
    configFile: false,
    plugins: mergedPlugins,
    logLevel: 'silent',
    build: {
      ...(ctx.loadedUserConfig.build ?? {}),
      outDir: safeOutDir,
      emptyOutDir: false,
      reportCompressedSize: false,
    },
  });
  const durationMs = Math.round((performance.now() - startMs) * 100) / 100;
  assertBuildNotAborted(signal, 'after vite build');

  const verification = verifyBuildOutput(safeOutDir);
  if (!verification.ok) {
    throw new Error(
      `Release build artifact verification failed (${verification.errors.length} error(s)):\n- ${verification.errors.join('\n- ')}`,
    );
  }

  const manifest = buildArtifactManifest(
    resolvedRepoRoot,
    safeOutDir,
    verification,
    resolvedBase,
    ctx.metadata,
  );
  const budgets = evaluateBuildBudgets(manifest);
  if (!budgets.ok) {
    throw new Error(
      `Release build size budget check failed (${budgets.violations.length} violation(s)):\n- ${budgets.violations.map((v) => v.message).join('\n- ')}`,
    );
  }

  assertBuildNotAborted(signal, 'before manifest write');
  const manifestContent = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestBuffer = Buffer.from(manifestContent, 'utf8');
  fs.writeFileSync(path.join(safeOutDir, BUILD_MANIFEST_FILENAME), manifestBuffer);
  const manifestSha256 = sha256Hex(manifestBuffer);

  return {
    durationMs,
    manifest,
    manifestSha256,
    budgets,
  };
}

function resolveSafeProgrammaticOutDir(rawOutDir: string, resolvedRepoRoot: string): string {
  if (
    typeof rawOutDir !== 'string' ||
    rawOutDir.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawOutDir)
  ) {
    throw new Error(
      'Refusing unsafe outDir: path must be a non-empty string without NUL or ASCII control characters.',
    );
  }
  assertSafeWindowsPathSegments(rawOutDir, rawOutDir);
  const resolvedOutDir = path.resolve(resolvedRepoRoot, rawOutDir);
  return assertSafeOutDir(resolvedOutDir, resolvedRepoRoot);
}

export async function runSingleCleanBuild(
  repoRoot: string,
  outDir: string,
  signal?: AbortSignal,
): Promise<ReleaseBuildPassResult> {
  const resolvedRepoRoot = resolveSafeRepoRoot(repoRoot);
  const safeOutDir = resolveSafeProgrammaticOutDir(outDir, resolvedRepoRoot);
  const validatedSignal = assertOptionalAbortSignal(signal);
  assertBuildNotAborted(validatedSignal, 'before pass config load');
  const ctx = await prepareReleaseBuildContext(resolvedRepoRoot);
  return executeSingleCleanBuildPass(resolvedRepoRoot, safeOutDir, ctx, validatedSignal);
}

function compareStringArrays(
  label: string,
  a: readonly string[],
  b: readonly string[],
  diffs: string[],
): void {
  if (a.length !== b.length || a.some((item, idx) => item !== b[idx])) {
    diffs.push(`${label} mismatch: pass1=${JSON.stringify(a)} vs pass2=${JSON.stringify(b)}`);
  }
}

function validateBuildPassForCompare(pass: unknown, label: string): ReleaseBuildPassResult {
  if (!isPlainObject(pass)) {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(pass)}" (expected plain object).`);
  }
  const manifest = safeReadProp(pass, 'manifest', `${label}.manifest`);
  if (!isPlainObject(manifest)) {
    throw new Error(
      `Invalid ${label}.manifest "${formatUntrustedValue(manifest)}" (expected plain object).`,
    );
  }
  const entry = safeReadProp(manifest, 'entry', `${label}.manifest.entry`);
  if (!isPlainObject(entry)) {
    throw new Error(
      `Invalid ${label}.manifest.entry "${formatUntrustedValue(entry)}" (expected plain object).`,
    );
  }
  const copiedEntryArrays: Record<'scripts' | 'stylesheets', readonly string[]> = {
    scripts: [],
    stylesheets: [],
  };
  for (const arrKey of ['scripts', 'stylesheets'] as const) {
    const arrEntries = safeReadDenseArray(
      safeReadProp(entry, arrKey, `${label}.manifest.entry.${arrKey}`),
      `${label}.manifest.entry.${arrKey}`,
    );
    const copy: string[] = [];
    for (let i = 0; i < arrEntries.length; i += 1) {
      const item: unknown = arrEntries[i];
      if (typeof item !== 'string') {
        throw new Error(
          `Invalid ${label}.manifest.entry.${arrKey}[${i}] "${formatUntrustedValue(item)}" (expected string).`,
        );
      }
      copy.push(item);
    }
    copiedEntryArrays[arrKey] = copy;
  }
  const totals = safeReadProp(manifest, 'totals', `${label}.manifest.totals`);
  if (!isPlainObject(totals)) {
    throw new Error(
      `Invalid ${label}.manifest.totals "${formatUntrustedValue(totals)}" (expected plain object).`,
    );
  }
  const fileEntries = safeReadDenseArray(
    safeReadProp(manifest, 'files', `${label}.manifest.files`),
    `${label}.manifest.files`,
  );
  const copiedFiles: ArtifactFileEntry[] = [];
  for (let i = 0; i < fileEntries.length; i += 1) {
    const rawFileEntry: unknown = fileEntries[i];
    if (!isPlainObject(rawFileEntry)) {
      throw new Error(
        `Invalid ${label}.manifest.files[${i}] "${formatUntrustedValue(rawFileEntry)}" (expected plain object).`,
      );
    }
    const filePathVal = safeReadProp(rawFileEntry, 'path', `${label}.manifest.files[${i}].path`);
    if (typeof filePathVal !== 'string' || filePathVal.length === 0) {
      throw new Error(
        `Invalid ${label}.manifest.files[${i}].path "${formatUntrustedValue(filePathVal)}" (expected non-empty string).`,
      );
    }
    copiedFiles.push({
      path: filePathVal,
      kind: safeReadProp(rawFileEntry, 'kind', `${label}.manifest.files[${i}].kind`) as ArtifactKind,
      rawBytes: safeReadProp(rawFileEntry, 'rawBytes', `${label}.manifest.files[${i}].rawBytes`) as number,
      decimalKb: safeReadProp(rawFileEntry, 'decimalKb', `${label}.manifest.files[${i}].decimalKb`) as number,
      gzipBytes: safeReadProp(rawFileEntry, 'gzipBytes', `${label}.manifest.files[${i}].gzipBytes`) as number,
      gzipDecimalKb: safeReadProp(rawFileEntry, 'gzipDecimalKb', `${label}.manifest.files[${i}].gzipDecimalKb`) as number,
      sha256: safeReadProp(rawFileEntry, 'sha256', `${label}.manifest.files[${i}].sha256`) as string,
    });
  }
  const copiedTotals: BuildManifest['totals'] = {
    fileCount: safeReadProp(totals, 'fileCount', `${label}.manifest.totals.fileCount`) as number,
    rawBytes: safeReadProp(totals, 'rawBytes', `${label}.manifest.totals.rawBytes`) as number,
    decimalKb: safeReadProp(totals, 'decimalKb', `${label}.manifest.totals.decimalKb`) as number,
    gzipBytes: safeReadProp(totals, 'gzipBytes', `${label}.manifest.totals.gzipBytes`) as number,
    gzipDecimalKb: safeReadProp(totals, 'gzipDecimalKb', `${label}.manifest.totals.gzipDecimalKb`) as number,
    jsRawBytes: safeReadProp(totals, 'jsRawBytes', `${label}.manifest.totals.jsRawBytes`) as number,
    jsGzipBytes: safeReadProp(totals, 'jsGzipBytes', `${label}.manifest.totals.jsGzipBytes`) as number,
    cssRawBytes: safeReadProp(totals, 'cssRawBytes', `${label}.manifest.totals.cssRawBytes`) as number,
    cssGzipBytes: safeReadProp(totals, 'cssGzipBytes', `${label}.manifest.totals.cssGzipBytes`) as number,
    htmlRawBytes: safeReadProp(totals, 'htmlRawBytes', `${label}.manifest.totals.htmlRawBytes`) as number,
    htmlGzipBytes: safeReadProp(totals, 'htmlGzipBytes', `${label}.manifest.totals.htmlGzipBytes`) as number,
  };
  return {
    durationMs: safeReadProp(pass, 'durationMs', `${label}.durationMs`) as number,
    manifestSha256: safeReadProp(pass, 'manifestSha256', `${label}.manifestSha256`) as string,
    manifest: {
      schemaVersion: safeReadProp(manifest, 'schemaVersion', `${label}.manifest.schemaVersion`) as 1,
      packageName: safeReadProp(manifest, 'packageName', `${label}.manifest.packageName`) as string,
      packageVersion: safeReadProp(manifest, 'packageVersion', `${label}.manifest.packageVersion`) as string,
      base: safeReadProp(manifest, 'base', `${label}.manifest.base`) as string,
      phaserVersion: safeReadProp(manifest, 'phaserVersion', `${label}.manifest.phaserVersion`) as string,
      viteVersion: safeReadProp(manifest, 'viteVersion', `${label}.manifest.viteVersion`) as string,
      entry: {
        html: safeReadProp(entry, 'html', `${label}.manifest.entry.html`) as 'index.html',
        scripts: copiedEntryArrays.scripts,
        stylesheets: copiedEntryArrays.stylesheets,
      },
      totals: copiedTotals,
      files: copiedFiles,
      aggregateSha256: safeReadProp(manifest, 'aggregateSha256', `${label}.manifest.aggregateSha256`) as string,
    },
  };
}

export function compareBuildPasses(
  pass1: ReleaseBuildPassResult,
  pass2: ReleaseBuildPassResult,
): readonly string[] {
  const validPass1 = validateBuildPassForCompare(pass1, 'pass1');
  const validPass2 = validateBuildPassForCompare(pass2, 'pass2');
  const diffs: string[] = [];
  const m1 = validPass1.manifest;
  const m2 = validPass2.manifest;

  if (m1.schemaVersion !== m2.schemaVersion) {
    diffs.push(
      `schemaVersion mismatch: pass1=${formatUntrustedValue(m1.schemaVersion)} vs pass2=${formatUntrustedValue(m2.schemaVersion)}`,
    );
  }
  if (m1.packageName !== m2.packageName) {
    diffs.push(
      `packageName mismatch: pass1=${formatUntrustedValue(m1.packageName)} vs pass2=${formatUntrustedValue(m2.packageName)}`,
    );
  }
  if (m1.packageVersion !== m2.packageVersion) {
    diffs.push(
      `packageVersion mismatch: pass1=${formatUntrustedValue(m1.packageVersion)} vs pass2=${formatUntrustedValue(m2.packageVersion)}`,
    );
  }
  if (m1.base !== m2.base) {
    diffs.push(
      `base mismatch: pass1=${formatUntrustedValue(m1.base)} vs pass2=${formatUntrustedValue(m2.base)}`,
    );
  }
  if (m1.phaserVersion !== m2.phaserVersion) {
    diffs.push(
      `phaserVersion mismatch: pass1=${formatUntrustedValue(m1.phaserVersion)} vs pass2=${formatUntrustedValue(m2.phaserVersion)}`,
    );
  }
  if (m1.viteVersion !== m2.viteVersion) {
    diffs.push(
      `viteVersion mismatch: pass1=${formatUntrustedValue(m1.viteVersion)} vs pass2=${formatUntrustedValue(m2.viteVersion)}`,
    );
  }

  if (m1.entry.html !== m2.entry.html) {
    diffs.push(
      `entry.html mismatch: pass1=${formatUntrustedValue(m1.entry.html)} vs pass2=${formatUntrustedValue(m2.entry.html)}`,
    );
  }
  compareStringArrays('entry.scripts', m1.entry.scripts, m2.entry.scripts, diffs);
  compareStringArrays('entry.stylesheets', m1.entry.stylesheets, m2.entry.stylesheets, diffs);

  const totalKeys = [
    'fileCount',
    'rawBytes',
    'decimalKb',
    'gzipBytes',
    'gzipDecimalKb',
    'jsRawBytes',
    'jsGzipBytes',
    'cssRawBytes',
    'cssGzipBytes',
    'htmlRawBytes',
    'htmlGzipBytes',
  ] as const;
  for (const key of totalKeys) {
    if (m1.totals[key] !== m2.totals[key]) {
      diffs.push(
        `totals.${key} mismatch: pass1=${formatUntrustedValue(m1.totals[key])} vs pass2=${formatUntrustedValue(m2.totals[key])}`,
      );
    }
  }

  const map1 = new Map<string, ArtifactFileEntry>();
  const map2 = new Map<string, ArtifactFileEntry>();

  for (const entry of m1.files) {
    if (map1.has(entry.path)) {
      diffs.push(`Duplicate file entry in pass 1: ${entry.path}`);
    } else {
      map1.set(entry.path, entry);
    }
  }
  for (const entry of m2.files) {
    if (map2.has(entry.path)) {
      diffs.push(`Duplicate file entry in pass 2: ${entry.path}`);
    } else {
      map2.set(entry.path, entry);
    }
  }

  const paths1 = m1.files.map((f) => f.path);
  const paths2 = m2.files.map((f) => f.path);
  if (
    paths1.length === paths2.length &&
    map1.size === map2.size &&
    paths1.some((p, idx) => p !== paths2[idx])
  ) {
    const sameSet = paths1.every((p) => map2.has(p));
    if (sameSet) {
      diffs.push(
        `File entry order mismatch: pass1=${JSON.stringify(paths1)} vs pass2=${JSON.stringify(paths2)}`,
      );
    }
  }

  const allPaths = Array.from(new Set([...map1.keys(), ...map2.keys()])).sort(compareAscii);
  for (const relPath of allPaths) {
    const f1 = map1.get(relPath);
    const f2 = map2.get(relPath);
    if (f1 === undefined) {
      diffs.push(`File present only in pass 2: ${relPath}`);
      continue;
    }
    if (f2 === undefined) {
      diffs.push(`File present only in pass 1: ${relPath}`);
      continue;
    }
    if (f1.kind !== f2.kind) {
      diffs.push(
        `Artifact kind mismatch for ${relPath}: pass1=${formatUntrustedValue(f1.kind)} vs pass2=${formatUntrustedValue(f2.kind)}`,
      );
    }
    if (f1.rawBytes !== f2.rawBytes) {
      diffs.push(
        `Byte size mismatch for ${relPath}: pass1=${formatUntrustedValue(f1.rawBytes)}B vs pass2=${formatUntrustedValue(f2.rawBytes)}B`,
      );
    }
    if (f1.decimalKb !== f2.decimalKb) {
      diffs.push(
        `decimalKb mismatch for ${relPath}: pass1=${formatUntrustedValue(f1.decimalKb)} vs pass2=${formatUntrustedValue(f2.decimalKb)}`,
      );
    }
    if (f1.gzipBytes !== f2.gzipBytes) {
      diffs.push(
        `gzipBytes mismatch for ${relPath}: pass1=${formatUntrustedValue(f1.gzipBytes)}B vs pass2=${formatUntrustedValue(f2.gzipBytes)}B`,
      );
    }
    if (f1.gzipDecimalKb !== f2.gzipDecimalKb) {
      diffs.push(
        `gzipDecimalKb mismatch for ${relPath}: pass1=${formatUntrustedValue(f1.gzipDecimalKb)} vs pass2=${formatUntrustedValue(f2.gzipDecimalKb)}`,
      );
    }
    if (f1.sha256 !== f2.sha256) {
      diffs.push(
        `SHA-256 mismatch for ${relPath}: pass1=${formatUntrustedValue(f1.sha256)} vs pass2=${formatUntrustedValue(f2.sha256)}`,
      );
    }
  }

  if (m1.aggregateSha256 !== m2.aggregateSha256) {
    diffs.push(
      `aggregateSha256 mismatch: pass1=${formatUntrustedValue(m1.aggregateSha256)} vs pass2=${formatUntrustedValue(m2.aggregateSha256)}`,
    );
  }
  if (validPass1.manifestSha256 !== validPass2.manifestSha256) {
    diffs.push(
      `build-manifest.json SHA-256 mismatch: pass1=${formatUntrustedValue(validPass1.manifestSha256)} vs pass2=${formatUntrustedValue(validPass2.manifestSha256)}`,
    );
  }

  return diffs;
}

export async function runReleaseBuild(
  options: BuildCliOptions,
  repoRoot: string = REPO_ROOT,
  signal?: AbortSignal,
): Promise<ReleaseBuildReport> {
  const rawOpts: unknown = options;
  if (!isPlainObject(rawOpts)) {
    throw new Error(
      `Invalid build options "${formatUntrustedValue(rawOpts)}" (expected plain object).`,
    );
  }
  const resolvedRepoRoot = resolveSafeRepoRoot(repoRoot);
  const safeOutDir = resolveSafeProgrammaticOutDir(
    safeReadProp(rawOpts, 'outDir', 'build options.outDir') as string,
    resolvedRepoRoot,
  );
  const rawVerifyReproducible: unknown = safeReadProp(
    rawOpts,
    'verifyReproducible',
    'build options.verifyReproducible',
  );
  if (typeof rawVerifyReproducible !== 'boolean') {
    throw new Error(
      `Invalid verifyReproducible "${formatUntrustedValue(rawVerifyReproducible)}" (expected boolean).`,
    );
  }
  const rawJson: unknown = safeReadProp(rawOpts, 'json', 'build options.json');
  if (rawJson !== undefined && typeof rawJson !== 'boolean') {
    throw new Error(`Invalid json "${formatUntrustedValue(rawJson)}" (expected boolean).`);
  }
  const rawHelp: unknown = safeReadProp(rawOpts, 'help', 'build options.help');
  if (rawHelp !== undefined && typeof rawHelp !== 'boolean') {
    throw new Error(`Invalid help "${formatUntrustedValue(rawHelp)}" (expected boolean).`);
  }
  const validatedSignal = assertOptionalAbortSignal(signal);
  assertBuildNotAborted(validatedSignal, 'before pass 1 config load');
  const ctx = await prepareReleaseBuildContext(resolvedRepoRoot);

  const pass1 = await executeSingleCleanBuildPass(resolvedRepoRoot, safeOutDir, ctx, validatedSignal);
  if (!rawVerifyReproducible) {
    return {
      ok: true,
      outDir: safeOutDir,
      reproducibleVerified: false,
      reproducible: null,
      pass1,
      pass2: null,
      diffSummary: [],
      ...(pass1.budgets !== undefined ? { budgets: pass1.budgets } : {}),
    };
  }

  assertBuildNotAborted(validatedSignal, 'before pass 2 config load');
  // Reload vite.config.ts fresh on Pass 2 so dynamic config values / stateful plugins are re-evaluated independently.
  const ctx2 = await prepareReleaseBuildContext(resolvedRepoRoot);
  const pass2 = await executeSingleCleanBuildPass(resolvedRepoRoot, safeOutDir, ctx2, validatedSignal);
  const diffSummary = compareBuildPasses(pass1, pass2);
  const reproducible = diffSummary.length === 0;
  const activeBudgets = pass2.budgets ?? pass1.budgets;

  return {
    ok: reproducible,
    outDir: safeOutDir,
    reproducibleVerified: true,
    reproducible,
    pass1,
    pass2,
    diffSummary,
    ...(activeBudgets !== undefined ? { budgets: activeBudgets } : {}),
  };
}

export function formatUsage(): string {
  return [
    'Usage: node --import ./tools/balance/ts-loader.mjs tools/release/build.ts [options]',
    '',
    'Options:',
    '  --out-dir <path>         Output directory (default: <repoRoot>/dist; must be strictly inside repo or OS tmpdir)',
    '  --verify-reproducible    Run two clean builds back-to-back and verify 100% byte-identical artifacts & manifest',
    '  --json                   Emit machine-readable ReleaseBuildReport JSON only to stdout',
    '  -h, --help               Show this help message',
  ].join('\n');
}

function formatFiniteFixed(value: unknown, digits = 2): string {
  return formatFiniteFixedNoNegZero(value, digits);
}

const VALUE_TAKING_BUILD_FLAGS: ReadonlySet<string> = new Set(['--out-dir']);

export function formatHumanReport(report: ReleaseBuildReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release build report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release build report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release build report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const rawReproducibleVerified = safeReadProp(
    rawReport,
    'reproducibleVerified',
    'release build report.reproducibleVerified',
  );
  if (typeof rawReproducibleVerified !== 'boolean') {
    throw new Error(
      `Invalid release build report.reproducibleVerified "${formatUntrustedValue(rawReproducibleVerified)}" (expected boolean).`,
    );
  }
  const rawReproducible = safeReadProp(
    rawReport,
    'reproducible',
    'release build report.reproducible',
  );
  if (rawReproducible !== null && typeof rawReproducible !== 'boolean') {
    throw new Error(
      `Invalid release build report.reproducible "${formatUntrustedValue(rawReproducible)}" (expected boolean or null).`,
    );
  }
  const rawDiffSummary = safeReadProp(
    rawReport,
    'diffSummary',
    'release build report.diffSummary',
  );
  const diffSummarySnap = safeReadDenseArray(
    rawDiffSummary,
    'release build report.diffSummary',
  ).map((item) => formatUntrustedValue(item));

  const rawPass1 = safeReadProp(rawReport, 'pass1', 'release build report.pass1');
  if (!isPlainObject(rawPass1)) {
    throw new Error(
      `Invalid release build report.pass1 "${formatUntrustedValue(rawPass1)}" (expected plain object).`,
    );
  }
  const rawPass2 = safeReadProp(rawReport, 'pass2', 'release build report.pass2');
  if (rawPass2 !== null && rawPass2 !== undefined && !isPlainObject(rawPass2)) {
    throw new Error(
      `Invalid release build report.pass2 "${formatUntrustedValue(rawPass2)}" (expected plain object or null).`,
    );
  }
  const activePass = rawPass2 !== null && rawPass2 !== undefined ? rawPass2 : rawPass1;
  const rawManifest = safeReadProp(activePass, 'manifest', 'release build report manifest');
  if (!isPlainObject(rawManifest)) {
    throw new Error(
      `Invalid release build report manifest "${formatUntrustedValue(rawManifest)}" (expected plain object).`,
    );
  }
  const rawFiles = safeReadDenseArray(
    safeReadProp(rawManifest, 'files', 'release build report manifest.files'),
    'release build report manifest.files',
  );
  const rawTotals = safeReadProp(rawManifest, 'totals', 'release build report manifest.totals');
  if (!isPlainObject(rawTotals)) {
    throw new Error(
      `Invalid release build report manifest.totals "${formatUntrustedValue(rawTotals)}" (expected plain object).`,
    );
  }

  const snapFiles: Array<{
    readonly path: string;
    readonly kind: string;
    readonly rawBytes: string;
    readonly decimalKb: string;
    readonly gzipDecimalKb: string;
    readonly sha16: string;
  }> = [];
  let pathWidth = 4;
  for (let i = 0; i < rawFiles.length; i += 1) {
    const entry: unknown = rawFiles[i];
    if (!isPlainObject(entry)) {
      throw new Error(
        `Invalid release build report manifest.files[${i}] "${formatUntrustedValue(entry)}" (expected plain object).`,
      );
    }
    const p = formatUntrustedValue(
      safeReadProp(entry, 'path', `release build report manifest.files[${i}].path`),
    );
    if (p.length > pathWidth) {
      pathWidth = p.length;
    }
    snapFiles.push({
      path: p,
      kind: formatUntrustedValue(
        safeReadProp(entry, 'kind', `release build report manifest.files[${i}].kind`),
      ),
      rawBytes: formatUntrustedValue(
        safeReadProp(entry, 'rawBytes', `release build report manifest.files[${i}].rawBytes`),
      ),
      decimalKb: formatFiniteFixed(
        safeReadProp(entry, 'decimalKb', `release build report manifest.files[${i}].decimalKb`),
        2,
      ),
      gzipDecimalKb: formatFiniteFixed(
        safeReadProp(
          entry,
          'gzipDecimalKb',
          `release build report manifest.files[${i}].gzipDecimalKb`,
        ),
        2,
      ),
      sha16: formatUntrustedValue(
        safeReadProp(entry, 'sha256', `release build report manifest.files[${i}].sha256`),
      ).slice(0, 16),
    });
  }

  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Build — ${formatUntrustedValue(safeReadProp(rawManifest, 'packageName', 'release build report manifest.packageName'))}@${formatUntrustedValue(safeReadProp(rawManifest, 'packageVersion', 'release build report manifest.packageVersion'))} (Vite ${formatUntrustedValue(safeReadProp(rawManifest, 'viteVersion', 'release build report manifest.viteVersion'))}, Phaser ${formatUntrustedValue(safeReadProp(rawManifest, 'phaserVersion', 'release build report manifest.phaserVersion'))}, base=${formatUntrustedValue(safeReadProp(rawManifest, 'base', 'release build report manifest.base'))})`,
  );
  lines.push(
    `Output Dir : ${formatUntrustedValue(safeReadProp(rawReport, 'outDir', 'release build report.outDir'))}`,
  );
  lines.push(
    `Build Time : pass1=${formatFiniteFixed(safeReadProp(rawPass1, 'durationMs', 'release build report.pass1.durationMs'), 2)} ms${
      rawPass2 !== null && rawPass2 !== undefined
        ? ` | pass2=${formatFiniteFixed(safeReadProp(rawPass2, 'durationMs', 'release build report.pass2.durationMs'), 2)} ms`
        : ''
    }`,
  );
  lines.push('');

  const header = [
    'Path'.padEnd(pathWidth),
    'Kind'.padEnd(8),
    'Raw (B)'.padStart(10),
    'Size (kB)'.padStart(11),
    'Gzip9 (kB)'.padStart(11),
    'SHA-256 (16)',
  ].join('  ');
  lines.push(header);
  lines.push('-'.repeat(header.length));

  for (const entry of snapFiles) {
    lines.push(
      [
        entry.path.padEnd(pathWidth),
        entry.kind.padEnd(8),
        entry.rawBytes.padStart(10),
        entry.decimalKb.padStart(11),
        entry.gzipDecimalKb.padStart(11),
        entry.sha16,
      ].join('  '),
    );
  }

  lines.push('-'.repeat(header.length));
  lines.push(
    `Totals (${formatUntrustedValue(safeReadProp(rawTotals, 'fileCount', 'release build report manifest.totals.fileCount'))} files): raw=${formatUntrustedValue(safeReadProp(rawTotals, 'rawBytes', 'release build report manifest.totals.rawBytes'))} B (${formatFiniteFixed(safeReadProp(rawTotals, 'decimalKb', 'release build report manifest.totals.decimalKb'), 2)} kB, decimal kB=B/1000) | gzip9=${formatUntrustedValue(safeReadProp(rawTotals, 'gzipBytes', 'release build report manifest.totals.gzipBytes'))} B (${formatFiniteFixed(safeReadProp(rawTotals, 'gzipDecimalKb', 'release build report manifest.totals.gzipDecimalKb'), 2)} kB)`,
  );
  lines.push(
    `Breakdown        : js=${formatUntrustedValue(safeReadProp(rawTotals, 'jsRawBytes', 'release build report manifest.totals.jsRawBytes'))} B (gzip9 ${formatUntrustedValue(safeReadProp(rawTotals, 'jsGzipBytes', 'release build report manifest.totals.jsGzipBytes'))} B) | css=${formatUntrustedValue(safeReadProp(rawTotals, 'cssRawBytes', 'release build report manifest.totals.cssRawBytes'))} B (gzip9 ${formatUntrustedValue(safeReadProp(rawTotals, 'cssGzipBytes', 'release build report manifest.totals.cssGzipBytes'))} B) | html=${formatUntrustedValue(safeReadProp(rawTotals, 'htmlRawBytes', 'release build report manifest.totals.htmlRawBytes'))} B (gzip9 ${formatUntrustedValue(safeReadProp(rawTotals, 'htmlGzipBytes', 'release build report manifest.totals.htmlGzipBytes'))} B)`,
  );
  lines.push(
    `Aggregate SHA256 : ${formatUntrustedValue(safeReadProp(rawManifest, 'aggregateSha256', 'release build report manifest.aggregateSha256'))}`,
  );
  lines.push(
    `Manifest SHA256  : ${formatUntrustedValue(safeReadProp(activePass, 'manifestSha256', 'release build report activePass.manifestSha256'))} (build-manifest.json)`,
  );

  const rawReportBudgets = safeReadProp(rawReport, 'budgets', 'release build report.budgets');
  const rawBudgets =
    rawReportBudgets !== undefined
      ? rawReportBudgets
      : safeReadProp(activePass, 'budgets', 'release build report activePass.budgets');
  if (rawBudgets !== undefined) {
    if (!isPlainObject(rawBudgets)) {
      throw new Error(
        `Invalid release build report.budgets "${formatUntrustedValue(rawBudgets)}" (expected plain object).`,
      );
    }
    const budgetsOk = safeReadProp(rawBudgets, 'ok', 'release build report.budgets.ok');
    if (typeof budgetsOk !== 'boolean') {
      throw new Error(
        `Invalid release build report.budgets.ok "${formatUntrustedValue(budgetsOk)}" (expected boolean).`,
      );
    }
    const rawViolations = safeReadDenseArray(
      safeReadProp(rawBudgets, 'violations', 'release build report.budgets.violations'),
      'release build report.budgets.violations',
    );
    const violsSnap: string[] = [];
    for (let i = 0; i < rawViolations.length; i += 1) {
      const v: unknown = rawViolations[i];
      violsSnap.push(
        isPlainObject(v)
          ? formatUntrustedValue(
              safeReadProp(v, 'message', `release build report.budgets.violations[${i}].message`),
            )
          : formatUntrustedValue(v),
      );
    }
    if (budgetsOk) {
      lines.push(
        `Budgets          : PASS (${formatUntrustedValue(safeReadProp(rawBudgets, 'evaluatedChunkCount', 'release build report.budgets.evaluatedChunkCount'))} JS chunks + JS/CSS totals within ceilings)`,
      );
    } else {
      lines.push(`Budgets          : FAILED (${violsSnap.length} violation(s))`);
      for (const msg of violsSnap) {
        lines.push(`  - ${msg}`);
      }
    }
  }

  if (!rawReproducibleVerified) {
    lines.push('Reproducibility  : NOT VERIFIED (pass --verify-reproducible to run 2x clean check)');
  } else if (rawReproducible === true) {
    lines.push('Reproducibility  : VERIFIED (pass1 === pass2, 100% byte-identical)');
  } else {
    lines.push(`Reproducibility  : FAILED (${diffSummarySnap.length} difference(s))`);
    for (const diffLine of diffSummarySnap) {
      lines.push(`  - ${diffLine}`);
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
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_BUILD_FLAGS);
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
    const options = parseBuildCliArgs(rawArgs, REPO_ROOT);
    if (options.help) {
      process.stdout.write(`${formatUsage()}\n`);
      return;
    }

    const report = await runReleaseBuild(options, REPO_ROOT, abortController.signal);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatHumanReport(report)}\n`);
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
