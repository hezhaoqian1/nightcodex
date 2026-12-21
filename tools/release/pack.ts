import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  FORBIDDEN_RELEASE_HTML_TAGS,
  assertSafeOutDir,
  classifyArtifactKind,
  compareAscii,
  evaluateBuildBudgets,
  findForbiddenSymlinkAncestor,
  formatFiniteFixedNoNegZero,
  formatUnknownError as formatSafeUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  isSafeBuffer,
  readRegularFileSafeBounded as readRegularFileSafeBoundedShared,
  safeReadDenseArray,
  safeReadProp,
  scanArtifactExternalUrls,
  scanHtmlStartTags,
  toSafeBufferView,
  validateCliArgv,
  validateWindowsPathPrefix,
  validateWindowsPathSegments,
  verifyBuildOutput,
  wantsJsonFlagFromRawArgs,
  type ArtifactKind,
  type BuildManifest,
  type HtmlStartTag,
} from './build';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

const TAR_BLOCK_SIZE = 512;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MiB anti-zip-bomb guard
const MAX_SHA256_FILE_BYTES = 4096;
const BUILD_MANIFEST_FILENAME = 'build-manifest.json';

const VALID_ARTIFACT_KINDS: ReadonlySet<string> = new Set<ArtifactKind>([
  'html',
  'js',
  'css',
  'manifest',
  'license',
  'other',
]);

const ARCHIVE_TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.html',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.json',
  '.md',
  '.svg',
  '.txt',
]);

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const OPEN_READONLY_NOFOLLOW =
  fs.constants.O_RDONLY |
  (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);

export interface VerifiedArchiveManifestInfo {
  readonly manifest: BuildManifest;
  readonly manifestRawBytes: number;
}

export interface VerifiedArchiveBindingView {
  readonly archiveSha256: string;
  readonly archiveBytes: number;
  readonly fileCount: number;
  readonly aggregateSha256: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly uncompressedTarBytes: number;
  readonly frozenManifest: VerifiedArchiveManifestInfo;
}

// Module-private unforgeable provenance tables: only manifests and reports parsed and verified by
// verifyAndReadReleaseArchive() inside this module can be registered here.
const VERIFIED_ARCHIVE_MANIFEST_BINDINGS = new WeakMap<
  VerifiedArchiveManifestInfo,
  VerifiedArchiveBindingView
>();
const VERIFIED_ARCHIVE_REPORT_BINDINGS = new WeakMap<
  ReleaseVerifyReport,
  VerifiedArchiveBindingView
>();

function freezeVerifiedArchiveManifest(
  info: VerifiedArchiveManifestInfo,
): VerifiedArchiveManifestInfo {
  const m = info.manifest;
  const frozenFiles = Object.freeze(
    m.files.map((f) =>
      Object.freeze({
        path: f.path,
        kind: f.kind,
        rawBytes: f.rawBytes,
        decimalKb: f.decimalKb,
        gzipBytes: f.gzipBytes,
        gzipDecimalKb: f.gzipDecimalKb,
        sha256: f.sha256,
      }),
    ),
  );
  const frozenManifest: BuildManifest = Object.freeze({
    schemaVersion: m.schemaVersion,
    packageName: m.packageName,
    packageVersion: m.packageVersion,
    base: m.base,
    phaserVersion: m.phaserVersion,
    viteVersion: m.viteVersion,
    entry: Object.freeze({
      html: m.entry.html,
      scripts: Object.freeze([...m.entry.scripts]),
      stylesheets: Object.freeze([...m.entry.stylesheets]),
    }),
    totals: Object.freeze({
      fileCount: m.totals.fileCount,
      rawBytes: m.totals.rawBytes,
      decimalKb: m.totals.decimalKb,
      gzipBytes: m.totals.gzipBytes,
      gzipDecimalKb: m.totals.gzipDecimalKb,
      jsRawBytes: m.totals.jsRawBytes,
      jsGzipBytes: m.totals.jsGzipBytes,
      cssRawBytes: m.totals.cssRawBytes,
      cssGzipBytes: m.totals.cssGzipBytes,
      htmlRawBytes: m.totals.htmlRawBytes,
      htmlGzipBytes: m.totals.htmlGzipBytes,
    }),
    files: frozenFiles,
    aggregateSha256: m.aggregateSha256,
  });
  return Object.freeze({
    manifest: frozenManifest,
    manifestRawBytes: info.manifestRawBytes,
  });
}

export function lookupVerifiedArchiveBinding(
  source: {
    readonly archiveVerify?: unknown;
    readonly verifiedManifest?: unknown;
  },
  expectedArchiveSha256: string,
  maxUncompressedBytes: number,
): VerifiedArchiveBindingView | null {
  if (
    typeof expectedArchiveSha256 !== 'string' ||
    !SHA256_HEX_RE.test(expectedArchiveSha256) ||
    typeof maxUncompressedBytes !== 'number' ||
    !Number.isSafeInteger(maxUncompressedBytes) ||
    maxUncompressedBytes <= 0 ||
    source === null ||
    typeof source !== 'object'
  ) {
    return null;
  }
  let rawManifest: unknown;
  let rawVerify: unknown;
  try {
    rawManifest = source.verifiedManifest;
    rawVerify = source.archiveVerify;
  } catch {
    return null;
  }
  const hasManifestArg = rawManifest !== undefined && rawManifest !== null;
  const hasVerifyArg = rawVerify !== undefined && rawVerify !== null;
  if (!hasManifestArg && !hasVerifyArg) {
    return null;
  }

  let manifestBinding: VerifiedArchiveBindingView | undefined;
  if (hasManifestArg) {
    if (typeof rawManifest !== 'object') {
      return null;
    }
    try {
      manifestBinding = VERIFIED_ARCHIVE_MANIFEST_BINDINGS.get(
        rawManifest as VerifiedArchiveManifestInfo,
      );
    } catch {
      return null;
    }
    if (manifestBinding === undefined) {
      return null;
    }
  }

  let verifyBinding: VerifiedArchiveBindingView | undefined;
  if (hasVerifyArg) {
    if (typeof rawVerify !== 'object') {
      return null;
    }
    try {
      verifyBinding = VERIFIED_ARCHIVE_REPORT_BINDINGS.get(rawVerify as ReleaseVerifyReport);
    } catch {
      return null;
    }
    if (verifyBinding === undefined) {
      return null;
    }
  }

  if (manifestBinding !== undefined && verifyBinding !== undefined) {
    if (
      verifyBinding.archiveSha256 !== manifestBinding.archiveSha256 ||
      verifyBinding.archiveBytes !== manifestBinding.archiveBytes ||
      verifyBinding.fileCount !== manifestBinding.fileCount ||
      verifyBinding.uncompressedTarBytes !== manifestBinding.uncompressedTarBytes ||
      verifyBinding.aggregateSha256 !== manifestBinding.aggregateSha256 ||
      verifyBinding.packageName !== manifestBinding.packageName ||
      verifyBinding.packageVersion !== manifestBinding.packageVersion
    ) {
      return null;
    }
  }

  const binding = manifestBinding ?? verifyBinding;
  if (
    binding === undefined ||
    binding.archiveSha256 !== expectedArchiveSha256 ||
    binding.uncompressedTarBytes > maxUncompressedBytes
  ) {
    return null;
  }
  return binding;
}

export function lookupVerifiedArchiveManifestBinding(
  verifiedManifest: unknown,
  expectedArchiveSha256: string,
  maxUncompressedBytes: number,
): VerifiedArchiveManifestInfo | null {
  if (verifiedManifest === undefined || verifiedManifest === null) {
    return null;
  }
  const binding = lookupVerifiedArchiveBinding(
    { verifiedManifest },
    expectedArchiveSha256,
    maxUncompressedBytes,
  );
  return binding !== null ? binding.frozenManifest : null;
}

export function createDerivedVerifiedArchiveReport(params: {
  readonly sourceVerify?: unknown;
  readonly sourceManifest?: unknown;
  readonly expectedArchiveSha256: string;
  readonly maxUncompressedBytes: number;
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly durationMs: number;
}): {
  readonly report: ReleaseVerifyReport;
  readonly verifiedManifest: VerifiedArchiveManifestInfo;
} | null {
  if (params === null || typeof params !== 'object') {
    return null;
  }
  let sourceVerify: unknown;
  let sourceManifest: unknown;
  let expectedArchiveSha256: unknown;
  let maxUncompressedBytes: unknown;
  let archivePath: unknown;
  let sha256FilePath: unknown;
  let durationMs: unknown;
  try {
    sourceVerify = params.sourceVerify;
    sourceManifest = params.sourceManifest;
    expectedArchiveSha256 = params.expectedArchiveSha256;
    maxUncompressedBytes = params.maxUncompressedBytes;
    archivePath = params.archivePath;
    sha256FilePath = params.sha256FilePath;
    durationMs = params.durationMs;
  } catch {
    return null;
  }
  if (
    typeof expectedArchiveSha256 !== 'string' ||
    typeof maxUncompressedBytes !== 'number' ||
    typeof archivePath !== 'string' ||
    typeof sha256FilePath !== 'string' ||
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs)
  ) {
    return null;
  }
  const binding = lookupVerifiedArchiveBinding(
    {
      archiveVerify: sourceVerify,
      verifiedManifest: sourceManifest,
    },
    expectedArchiveSha256,
    maxUncompressedBytes,
  );
  if (binding === null) {
    return null;
  }
  const derivedReport: ReleaseVerifyReport = {
    ok: true,
    mode: 'verify',
    archivePath,
    sha256FilePath,
    archiveBytes: binding.archiveBytes,
    archiveSha256: binding.archiveSha256,
    packageName: binding.packageName,
    packageVersion: binding.packageVersion,
    fileCount: binding.fileCount,
    aggregateSha256: binding.aggregateSha256,
    budgetsOk: true,
    durationMs,
    errors: [],
  };
  VERIFIED_ARCHIVE_REPORT_BINDINGS.set(derivedReport, binding);
  return {
    report: derivedReport,
    verifiedManifest: binding.frozenManifest,
  };
}

function decodeStrictUtf8(buf: Buffer, label: string): string {
  try {
    return STRICT_UTF8_DECODER.decode(buf);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    throw new Error(`${label} is not valid UTF-8: ${msg}`);
  }
}

export interface PackCliOptions {
  readonly mode: 'pack' | 'verify';
  readonly distDir: string;
  readonly outDir: string | null;
  readonly outFile: string | null;
  readonly verifyArchivePath: string | null;
  readonly sha256FilePath: string | null;
  readonly json: boolean;
  readonly help: boolean;
}

export interface TarInputEntry {
  readonly path: string;
  readonly content: Buffer;
}

export interface ParsedTarFileEntry {
  readonly path: string;
  readonly content: Buffer;
  readonly rawBytes: number;
  readonly sha256: string;
}

export interface ParsedDeterministicArchive {
  readonly directories: readonly string[];
  readonly files: readonly ParsedTarFileEntry[];
}

export interface ReleasePackReport {
  readonly ok: boolean;
  readonly mode: 'pack';
  readonly distDir: string;
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly fileCount: number;
  readonly archiveBytes: number;
  readonly archiveSha256: string;
  readonly aggregateSha256: string;
  readonly durationMs: number;
  readonly errors: readonly string[];
}

export interface ReleaseVerifyReport {
  readonly ok: boolean;
  readonly mode: 'verify';
  readonly archivePath: string;
  readonly sha256FilePath: string;
  readonly archiveBytes: number;
  readonly archiveSha256: string;
  readonly packageName: string | null;
  readonly packageVersion: string | null;
  readonly fileCount: number;
  readonly aggregateSha256: string | null;
  readonly budgetsOk: boolean;
  readonly durationMs: number;
  readonly errors: readonly string[];
}

function hasOwn(obj: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function toDecimalKb(bytes: number): number {
  return Math.round((bytes / 1000) * 100) / 100;
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toPosixRelative(fromDir: string, targetPath: string): string {
  return path.relative(fromDir, targetPath).split(path.sep).join('/');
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

function resolveStrictRealpath(targetPath: string): string {
  try {
    return fs.realpathSync.native(targetPath);
  } catch {
    return fs.realpathSync(targetPath);
  }
}

function resolveCanonicalThroughExistingAncestor(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  const missingSegments: string[] = [];
  let cursor = resolved;
  for (;;) {
    try {
      const stat = fs.lstatSync(cursor);
      const realAncestor = safeRealpath(cursor);
      if (stat.isSymbolicLink() && realAncestor === cursor) {
        throw new Error(`Unresolvable symbolic link ancestor "${cursor}".`);
      }
      return missingSegments.length > 0
        ? path.join(realAncestor, ...missingSegments.reverse())
        : realAncestor;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw err;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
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

const WINDOWS_RESERVED_ARCHIVE_BASENAME_RE =
  /^(?:(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(?:\.|$)|conin\$|conout\$)/i;
const INVALID_ARCHIVE_FILENAME_CHARS_RE = /[\x00-\x1f\x7f<>:"/\\|?*]/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

function assertSafeWindowsPathPrefix(raw: string, displayLabel: string, contextLabel: string): void {
  const err = validateWindowsPathPrefix(raw, displayLabel, contextLabel);
  if (err !== null) {
    throw new Error(err);
  }
}

function assertSafeWindowsPathSegments(
  rawOrResolved: string,
  displayLabel: string,
  contextLabel: string,
): void {
  const err = validateWindowsPathSegments(rawOrResolved, displayLabel, contextLabel);
  if (err !== null) {
    throw new Error(err);
  }
}

function assertRawArchiveOutNotDirPath(raw: string): void {
  const trimmed = raw.trim();
  if (raw.endsWith('/') || raw.endsWith('\\') || /(?:^|[/\\])\.\.?$/.test(trimmed)) {
    throw new Error(
      `Invalid archive output --out path "${raw}": must target a ".tar.gz" file, not a directory.`,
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

function sanitizePackageSegment(raw: string, label: string): string {
  const trimmed = raw.trim();
  const safe = trimmed.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (safe.length === 0 || safe === '.' || safe === '..') {
    throw new Error(`Invalid ${label} "${raw}" for archive filename.`);
  }
  return safe;
}

function resolveSafePackRepoRoot(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawRepoRoot)
  ) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty directory path without NUL or ASCII control characters).`,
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

export function parsePackCliArgs(
  argv: readonly string[],
  repoRoot: string = REPO_ROOT,
): PackCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedRepoRoot = resolveSafePackRepoRoot(repoRoot);
  let distDir = path.join(resolvedRepoRoot, 'dist');
  let sawDistDir = false;
  let outDir: string | null = null;
  let outFile: string | null = null;
  let verifyArchivePath: string | null = null;
  let sha256FilePath: string | null = null;
  let json = false;
  let help = false;

  const validateCliPath = (raw: string, flag: string): string => {
    if (
      raw.trim().length === 0 ||
      raw.trimStart().startsWith('-') ||
      CONTROL_CHARS_RE.test(raw)
    ) {
      throw new Error(`Option ${flag} requires a non-empty path.`);
    }
    if (flag === '--out') {
      assertRawArchiveOutNotDirPath(raw);
    }
    assertSafeWindowsPathSegments(raw, raw, flag);
    const resolved = path.resolve(process.cwd(), raw);
    assertSafeWindowsPathSegments(resolved, raw, flag);
    return resolved;
  };

  const consumeValue = (
    flag: string,
    idx: number,
  ): { readonly resolved: string; readonly nextIdx: number } => {
    const next = validatedArgv[idx + 1];
    if (next === undefined) {
      throw new Error(`Option ${flag} requires a non-empty path.`);
    }
    return { resolved: validateCliPath(next, flag), nextIdx: idx + 1 };
  };

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--dist-dir') {
      const { resolved, nextIdx } = consumeValue('--dist-dir', i);
      distDir = resolved;
      sawDistDir = true;
      i = nextIdx;
    } else if (arg.startsWith('--dist-dir=')) {
      distDir = validateCliPath(arg.slice('--dist-dir='.length), '--dist-dir');
      sawDistDir = true;
    } else if (arg === '--out-dir') {
      const { resolved, nextIdx } = consumeValue('--out-dir', i);
      outDir = resolved;
      i = nextIdx;
    } else if (arg.startsWith('--out-dir=')) {
      outDir = validateCliPath(arg.slice('--out-dir='.length), '--out-dir');
    } else if (arg === '--out') {
      const { resolved, nextIdx } = consumeValue('--out', i);
      outFile = resolved;
      i = nextIdx;
    } else if (arg.startsWith('--out=')) {
      outFile = validateCliPath(arg.slice('--out='.length), '--out');
    } else if (arg === '--verify') {
      const { resolved, nextIdx } = consumeValue('--verify', i);
      verifyArchivePath = resolved;
      i = nextIdx;
    } else if (arg.startsWith('--verify=')) {
      verifyArchivePath = validateCliPath(arg.slice('--verify='.length), '--verify');
    } else if (arg === '--sha256-file') {
      const { resolved, nextIdx } = consumeValue('--sha256-file', i);
      sha256FilePath = resolved;
      i = nextIdx;
    } else if (arg.startsWith('--sha256-file=')) {
      sha256FilePath = validateCliPath(arg.slice('--sha256-file='.length), '--sha256-file');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (outDir !== null && outFile !== null) {
    throw new Error('Options --out-dir and --out are mutually exclusive.');
  }
  if (verifyArchivePath !== null) {
    if (sawDistDir || outDir !== null || outFile !== null) {
      throw new Error('Option --verify cannot be combined with --dist-dir, --out-dir, or --out.');
    }
    return {
      mode: 'verify',
      distDir,
      outDir: null,
      outFile: null,
      verifyArchivePath,
      sha256FilePath,
      json,
      help,
    };
  }
  if (sha256FilePath !== null) {
    throw new Error('Option --sha256-file is only valid together with --verify.');
  }

  return {
    mode: 'pack',
    distDir,
    outDir: outFile === null ? (outDir ?? path.join(resolvedRepoRoot, '.vite', 'release')) : null,
    outFile,
    verifyArchivePath: null,
    sha256FilePath: null,
    json,
    help,
  };
}

function validateSafeArchiveRelPath(entryPath: string, expectTrailingSlash: boolean): void {
  if (entryPath.length === 0) {
    throw new Error('Archive entry path must be non-empty.');
  }
  if (/[\x00-\x1f\x7f]/.test(entryPath) || entryPath.includes('\\')) {
    throw new Error(`Unsafe archive entry path "${entryPath}": contains control characters or backslashes.`);
  }
  if (entryPath.startsWith('/') || /^[A-Za-z]:/.test(entryPath)) {
    throw new Error(`Unsafe archive entry path "${entryPath}": absolute paths are forbidden.`);
  }
  if (expectTrailingSlash) {
    if (!entryPath.endsWith('/')) {
      throw new Error(`Directory archive entry "${entryPath}" must end with "/".`);
    }
  } else if (entryPath.endsWith('/')) {
    throw new Error(`Regular file archive entry "${entryPath}" must not end with "/".`);
  }

  const trimmed = expectTrailingSlash ? entryPath.slice(0, -1) : entryPath;
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new Error(`Unsafe archive entry path "${entryPath}": empty or traversal segment is forbidden.`);
    }
  }
}

function splitUstarNameAndPrefix(entryPath: string): { readonly name: string; readonly prefix: string } {
  const totalBytes = Buffer.byteLength(entryPath, 'utf8');
  if (totalBytes <= 100) {
    return { name: entryPath, prefix: '' };
  }
  const hasTrailing = entryPath.endsWith('/');
  const core = hasTrailing ? entryPath.slice(0, -1) : entryPath;
  let splitIdx = core.lastIndexOf('/');
  while (splitIdx > 0) {
    const prefix = core.slice(0, splitIdx);
    const name = `${core.slice(splitIdx + 1)}${hasTrailing ? '/' : ''}`;
    if (
      name.length > 0 &&
      Buffer.byteLength(prefix, 'utf8') <= 155 &&
      Buffer.byteLength(name, 'utf8') <= 100
    ) {
      return { name, prefix };
    }
    splitIdx = core.lastIndexOf('/', splitIdx - 1);
  }
  throw new Error(`Archive entry path "${entryPath}" exceeds POSIX USTAR length limits (prefix<=155B, name<=100B).`);
}

function writeOctalField(header: Buffer, offset: number, length: number, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid negative/non-integer octal field value: ${String(value)}.`);
  }
  const octal = value.toString(8);
  if (octal.length > length - 1) {
    throw new Error(`Octal value ${value} overflows ${length - 1}-digit USTAR field.`);
  }
  const padded = `${octal.padStart(length - 1, '0')}\0`;
  header.write(padded, offset, length, 'ascii');
}

function encodeUstarHeader(entryPath: string, size: number, typeflag: '0' | '5'): Buffer {
  validateSafeArchiveRelPath(entryPath, typeflag === '5');
  const { name, prefix } = splitUstarNameAndPrefix(entryPath);

  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0);
  header.write(name, 0, 100, 'utf8');
  writeOctalField(header, 100, 8, typeflag === '5' ? 0o755 : 0o644);
  writeOctalField(header, 108, 8, 0); // uid = 0
  writeOctalField(header, 116, 8, 0); // gid = 0
  writeOctalField(header, 124, 12, typeflag === '5' ? 0 : size);
  writeOctalField(header, 136, 12, 0); // mtime = 0 (deterministic Unix epoch)
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(typeflag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  writeOctalField(header, 329, 8, 0); // devmajor = 0
  writeOctalField(header, 337, 8, 0); // devminor = 0
  if (prefix.length > 0) {
    header.write(prefix, 345, 155, 'utf8');
  }

  let checksum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i]!;
  }
  const chksumField = `${checksum.toString(8).padStart(6, '0')}\0 `;
  header.write(chksumField, 148, 8, 'ascii');
  return header;
}

function deriveExpectedSortedDirs(filePaths: readonly string[]): readonly string[] {
  const dirSet = new Set<string>();
  for (const filePath of filePaths) {
    const parts = filePath.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      dirSet.add(`${parts.slice(0, i).join('/')}/`);
    }
  }
  return Array.from(dirSet).sort(compareAscii);
}

export function buildDeterministicTarGz(entries: readonly TarInputEntry[]): Buffer {
  const rawEntries = safeReadDenseArray(entries, 'archive entries');
  if (rawEntries.length === 0) {
    throw new Error('Cannot build deterministic archive with 0 file entries.');
  }

  const seenPaths = new Set<string>();
  const seenLowerPaths = new Set<string>();
  const normalizedEntries: TarInputEntry[] = [];

  for (let idx = 0; idx < rawEntries.length; idx += 1) {
    const entry: unknown = rawEntries[idx];
    if (!isPlainObject(entry)) {
      throw new Error(
        `Invalid archive entry "${formatUntrustedValue(entry)}" (expected { path: string, content: Buffer }).`,
      );
    }
    const rawPath: unknown = safeReadProp(entry, 'path', `archive entries[${idx}].path`);
    const rawContent: unknown = safeReadProp(entry, 'content', `archive entries[${idx}].content`);
    const safeContent = toSafeBufferView(rawContent);
    if (typeof rawPath !== 'string' || safeContent === null) {
      throw new Error(
        `Invalid archive entry "${formatUntrustedValue(entry)}" (expected { path: string, content: Buffer }).`,
      );
    }
    const entryPath = rawPath;
    const entryContent = safeContent;
    validateSafeArchiveRelPath(entryPath, false);
    if (seenPaths.has(entryPath)) {
      throw new Error(`Duplicate archive entry path "${entryPath}".`);
    }
    const lowerPath = entryPath.toLowerCase();
    if (seenLowerPaths.has(lowerPath)) {
      throw new Error(`Case-insensitive archive path collision: "${entryPath}".`);
    }
    if (entryContent.byteLength === 0) {
      throw new Error(`Zero-byte archive entry is forbidden: "${entryPath}".`);
    }
    seenPaths.add(entryPath);
    seenLowerPaths.add(lowerPath);
    normalizedEntries.push({ path: entryPath, content: entryContent });
  }

  const sortedFiles = [...normalizedEntries].sort((a, b) => compareAscii(a.path, b.path));
  const sortedDirs = deriveExpectedSortedDirs(sortedFiles.map((f) => f.path));

  for (const dirPath of sortedDirs) {
    const canonicalDirKey = dirPath.slice(0, -1);
    const lowerDirKey = canonicalDirKey.toLowerCase();
    if (seenPaths.has(canonicalDirKey)) {
      throw new Error(`Archive file/directory path collision: "${dirPath}".`);
    }
    if (seenLowerPaths.has(lowerDirKey)) {
      throw new Error(`Case-insensitive archive path collision: "${dirPath}".`);
    }
    seenPaths.add(canonicalDirKey);
    seenLowerPaths.add(lowerDirKey);
  }

  const chunks: Buffer[] = [];
  for (const dirPath of sortedDirs) {
    chunks.push(encodeUstarHeader(dirPath, 0, '5'));
  }
  for (const fileEntry of sortedFiles) {
    chunks.push(encodeUstarHeader(fileEntry.path, fileEntry.content.byteLength, '0'));
    chunks.push(fileEntry.content);
    const rem = fileEntry.content.byteLength % TAR_BLOCK_SIZE;
    if (rem !== 0) {
      chunks.push(Buffer.alloc(TAR_BLOCK_SIZE - rem, 0));
    }
  }
  // Standard POSIX tar end-of-archive: two 512-byte all-zero blocks
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0));

  const tarBuffer = Buffer.concat(chunks);
  const gzBuffer = zlib.gzipSync(tarBuffer, { level: 9 });

  if (
    gzBuffer.byteLength < 18 ||
    gzBuffer[0] !== 0x1f ||
    gzBuffer[1] !== 0x8b ||
    gzBuffer[2] !== 0x08 ||
    gzBuffer[3] !== 0x00
  ) {
    throw new Error('zlib.gzipSync did not produce a deterministic minimal RFC 1952 gzip header (FLG=0).');
  }
  // Normalize RFC 1952 gzip header MTIME=0 (bytes 4..7), XFL=0x02 (byte 8, max compression),
  // and OS=0x03 Unix (byte 9) so archives are 100% bit-for-bit identical across OSes.
  gzBuffer[4] = 0;
  gzBuffer[5] = 0;
  gzBuffer[6] = 0;
  gzBuffer[7] = 0;
  if (gzBuffer[8] !== 0x02) {
    throw new Error(
      `zlib.gzipSync(level: 9) produced unexpected XFL byte 0x${gzBuffer[8]!.toString(16).padStart(2, '0')} (expected 0x02).`,
    );
  }
  gzBuffer[9] = 0x03;

  return gzBuffer;
}

function readNullTerminatedUtf8(
  buf: Buffer,
  offset: number,
  maxLen: number,
  label: string,
): string {
  const slice = buf.subarray(offset, offset + maxLen);
  const nulIdx = slice.indexOf(0);
  if (nulIdx >= 0) {
    for (let i = nulIdx + 1; i < maxLen; i += 1) {
      if (slice[i] !== 0) {
        throw new Error(
          `Non-zero byte found after NUL terminator in deterministic USTAR field "${label}".`,
        );
      }
    }
  }
  const effective = nulIdx >= 0 ? slice.subarray(0, nulIdx) : slice;
  try {
    return STRICT_UTF8_DECODER.decode(effective);
  } catch {
    throw new Error(`Invalid UTF-8 byte sequence in USTAR field "${label}".`);
  }
}

function parseStrictOctalField(buf: Buffer, offset: number, length: number, label: string): number {
  const slice = buf.subarray(offset, offset + length);
  if (slice[length - 1] !== 0) {
    throw new Error(`Invalid USTAR octal field "${label}": missing trailing NUL terminator.`);
  }
  let raw = '';
  for (let i = 0; i < length - 1; i += 1) {
    const b = slice[i]!;
    if (b < 0x30 || b > 0x37) {
      throw new Error(
        `Invalid USTAR octal field "${label}": expected ${length - 1} zero-padded octal digits.`,
      );
    }
    raw += String.fromCharCode(b);
  }
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Out-of-range USTAR octal field "${label}": "${raw}".`);
  }
  return value;
}

function parseStrictChecksumField(buf: Buffer, offset: number): number {
  const slice = buf.subarray(offset, offset + 8);
  if (slice[6] !== 0x00 || slice[7] !== 0x20) {
    throw new Error('Invalid USTAR octal field "chksum": expected 6 octal digits followed by NUL and space.');
  }
  let raw = '';
  for (let i = 0; i < 6; i += 1) {
    const b = slice[i]!;
    if (b < 0x30 || b > 0x37) {
      throw new Error('Invalid USTAR octal field "chksum": expected 6 zero-padded octal digits.');
    }
    raw += String.fromCharCode(b);
  }
  return Number.parseInt(raw, 8);
}

function isAllZeroBlock(buf: Buffer, offset: number): boolean {
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    if (buf[offset + i] !== 0) {
      return false;
    }
  }
  return true;
}

function assertAllZeroSlice(buf: Buffer, offset: number, length: number, label: string): void {
  for (let i = 0; i < length; i += 1) {
    if (buf[offset + i] !== 0) {
      throw new Error(`Non-zero byte found in deterministic USTAR field "${label}".`);
    }
  }
}

function parseAndValidateDeterministicTarGzInternal(
  rawGzBuffer: Buffer,
  maxUncompressedBytes: number = DEFAULT_MAX_UNCOMPRESSED_BYTES,
): { readonly parsed: ParsedDeterministicArchive; readonly uncompressedTarBytes: number } {
  if (!Number.isSafeInteger(maxUncompressedBytes) || maxUncompressedBytes <= 0) {
    throw new Error(`Invalid maxUncompressedBytes "${formatUntrustedValue(maxUncompressedBytes)}" (expected positive safe integer).`);
  }
  const gzBuffer = toSafeBufferView(rawGzBuffer);
  if (gzBuffer === null) {
    throw new Error(
      `Invalid gzip archive buffer "${formatUntrustedValue(rawGzBuffer)}" (expected Buffer).`,
    );
  }
  if (
    gzBuffer.byteLength < 18 ||
    gzBuffer[0] !== 0x1f ||
    gzBuffer[1] !== 0x8b ||
    gzBuffer[2] !== 0x08
  ) {
    throw new Error('Archive is not a valid gzip stream (invalid RFC 1952 header).');
  }
  if (gzBuffer[3] !== 0x00) {
    throw new Error(
      `Archive gzip header FLG byte is 0x${gzBuffer[3]!.toString(16).padStart(2, '0')} (expected 0x00 without FNAME/FCOMMENT/FEXTRA).`,
    );
  }
  if (gzBuffer[4] !== 0 || gzBuffer[5] !== 0 || gzBuffer[6] !== 0 || gzBuffer[7] !== 0) {
    throw new Error('Archive gzip header MTIME is non-zero (violates deterministic packaging contract).');
  }
  if (gzBuffer[8] !== 0x02) {
    throw new Error(
      `Archive gzip header XFL byte is 0x${gzBuffer[8]!.toString(16).padStart(2, '0')} (expected deterministic 0x02 for level-9 deflate).`,
    );
  }
  if (gzBuffer[9] !== 0x03) {
    throw new Error(
      `Archive gzip header OS byte is 0x${gzBuffer[9]!.toString(16).padStart(2, '0')} (expected deterministic 0x03).`,
    );
  }

  // Strictly inflate the single raw deflate body and verify exact byte consumption + CRC32 + ISIZE
  // to reject both trailing non-gzip garbage and concatenated multi-member gzip streams.
  const deflateBody = gzBuffer.subarray(10, gzBuffer.byteLength - 8);
  let tarBuf: Buffer;
  let bytesConsumed: number;
  try {
    const rawInflated: unknown = zlib.inflateRawSync(deflateBody, {
      maxOutputLength: maxUncompressedBytes,
      info: true,
    });
    if (
      !isPlainObject(rawInflated) ||
      !isSafeBuffer(rawInflated['buffer']) ||
      !isPlainObject(rawInflated['engine']) ||
      typeof rawInflated['engine']['bytesWritten'] !== 'number'
    ) {
      throw new Error('Unexpected zlib.inflateRawSync({ info: true }) return shape.');
    }
    tarBuf = rawInflated['buffer'];
    bytesConsumed = rawInflated['engine']['bytesWritten'];
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    throw new Error(`Failed to inflate gzip archive (corrupt stream or exceeds ${maxUncompressedBytes}B safety cap): ${msg}`);
  }

  if (bytesConsumed !== deflateBody.byteLength) {
    throw new Error(
      `Gzip archive contains trailing garbage or concatenated members (consumed ${bytesConsumed} of ${deflateBody.byteLength} deflate bytes).`,
    );
  }

  const expectedCrc32 = gzBuffer.readUInt32LE(gzBuffer.byteLength - 8);
  const expectedIsize = gzBuffer.readUInt32LE(gzBuffer.byteLength - 4);
  const actualCrc32 = zlib.crc32(tarBuf);
  const actualIsize = tarBuf.byteLength >>> 0;
  if (actualCrc32 !== expectedCrc32) {
    throw new Error(
      `Gzip CRC32 mismatch (header=0x${expectedCrc32.toString(16)}, computed=0x${actualCrc32.toString(16)}).`,
    );
  }
  if (actualIsize !== expectedIsize) {
    throw new Error(`Gzip ISIZE mismatch (header=${expectedIsize}, computed=${actualIsize}).`);
  }

  if (tarBuf.byteLength < TAR_BLOCK_SIZE * 2 || tarBuf.byteLength % TAR_BLOCK_SIZE !== 0) {
    throw new Error(
      `Invalid tar stream length ${tarBuf.byteLength} (must be a non-empty multiple of 512 bytes).`,
    );
  }

  const directories: string[] = [];
  const files: ParsedTarFileEntry[] = [];
  const seenPaths = new Set<string>();
  const seenLowerPaths = new Set<string>();
  let sawEof = false;
  let offset = 0;

  while (offset < tarBuf.byteLength) {
    if (isAllZeroBlock(tarBuf, offset)) {
      let zeroBlocks = 0;
      while (offset < tarBuf.byteLength) {
        if (!isAllZeroBlock(tarBuf, offset)) {
          throw new Error(`Non-zero trailing data found after tar end-of-archive marker at offset ${offset}.`);
        }
        zeroBlocks += 1;
        offset += TAR_BLOCK_SIZE;
      }
      if (zeroBlocks < 2) {
        throw new Error('Truncated tar end-of-archive marker (expected at least two 512-byte zero blocks).');
      }
      sawEof = true;
      break;
    }

    const header = tarBuf.subarray(offset, offset + TAR_BLOCK_SIZE);
    const magic = header.subarray(257, 263).toString('ascii');
    if (magic !== 'ustar\0') {
      throw new Error(`Unsupported tar header magic "${magic}" at offset ${offset} (expected strict POSIX "ustar\\0").`);
    }
    const version = header.subarray(263, 265).toString('ascii');
    if (version !== '00') {
      throw new Error(`Unsupported USTAR version "${version}" at offset ${offset} (expected "00").`);
    }

    const storedChksum = parseStrictChecksumField(header, 148);
    let computedChksum = 0;
    for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
      computedChksum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    if (storedChksum !== computedChksum) {
      throw new Error(
        `Tar header checksum mismatch at offset ${offset} (stored=${storedChksum}, computed=${computedChksum}).`,
      );
    }

    const namePart = readNullTerminatedUtf8(header, 0, 100, 'name');
    if (namePart.length === 0) {
      throw new Error(`USTAR header at offset ${offset} has empty "name" field.`);
    }
    const prefixPart = readNullTerminatedUtf8(header, 345, 155, 'prefix');
    const fullPath = prefixPart.length > 0 ? `${prefixPart}/${namePart}` : namePart;

    const typeByte = header[156]!;
    if (typeByte !== 0x30 && typeByte !== 0x35) {
      throw new Error(
        `Archive entry "${fullPath}" has forbidden tar typeflag 0x${typeByte.toString(16)} (only '0' regular file and '5' directory are allowed).`,
      );
    }
    const isDir = typeByte === 0x35;

    const mode = parseStrictOctalField(header, 100, 8, 'mode');
    const expectedMode = isDir ? 0o755 : 0o644;
    if (mode !== expectedMode) {
      throw new Error(
        `Archive entry "${fullPath}" has non-deterministic mode 0o${mode.toString(8)} (expected 0o${expectedMode.toString(8)}).`,
      );
    }
    const uid = parseStrictOctalField(header, 108, 8, 'uid');
    const gid = parseStrictOctalField(header, 116, 8, 'gid');
    if (uid !== 0 || gid !== 0) {
      throw new Error(`Archive entry "${fullPath}" has non-zero uid/gid (${uid}/${gid}; expected 0/0).`);
    }
    const size = parseStrictOctalField(header, 124, 12, 'size');
    const mtime = parseStrictOctalField(header, 136, 12, 'mtime');
    if (mtime !== 0) {
      throw new Error(`Archive entry "${fullPath}" has non-zero mtime=${mtime} (must be 0 for determinism).`);
    }
    const devmajor = parseStrictOctalField(header, 329, 8, 'devmajor');
    const devminor = parseStrictOctalField(header, 337, 8, 'devminor');
    if (devmajor !== 0 || devminor !== 0) {
      throw new Error(`Archive entry "${fullPath}" has non-zero devmajor/devminor.`);
    }
    assertAllZeroSlice(header, 157, 100, 'linkname');
    assertAllZeroSlice(header, 265, 32, 'uname');
    assertAllZeroSlice(header, 297, 32, 'gname');
    assertAllZeroSlice(header, 500, 12, 'padding');

    validateSafeArchiveRelPath(fullPath, isDir);
    const canonicalSplit = splitUstarNameAndPrefix(fullPath);
    if (namePart !== canonicalSplit.name || prefixPart !== canonicalSplit.prefix) {
      throw new Error(
        `Archive entry "${fullPath}" uses non-canonical USTAR name/prefix split (violates deterministic packaging contract).`,
      );
    }
    const canonicalKey = isDir ? fullPath.slice(0, -1) : fullPath;
    const lowerKey = canonicalKey.toLowerCase();
    if (seenPaths.has(canonicalKey)) {
      throw new Error(`Duplicate or file/directory colliding archive entry "${fullPath}".`);
    }
    if (seenLowerPaths.has(lowerKey)) {
      throw new Error(`Case-insensitive archive path collision: "${fullPath}".`);
    }
    seenPaths.add(canonicalKey);
    seenLowerPaths.add(lowerKey);

    offset += TAR_BLOCK_SIZE;
    if (isDir) {
      if (files.length > 0) {
        throw new Error(`Directory archive entry "${fullPath}" appeared after regular file entries.`);
      }
      if (size !== 0) {
        throw new Error(`Directory archive entry "${fullPath}" must have size=0, got ${size}.`);
      }
      if (directories.length > 0 && compareAscii(directories[directories.length - 1]!, fullPath) >= 0) {
        throw new Error(`Directory entries are not strictly ASCII-sorted at "${fullPath}".`);
      }
      directories.push(fullPath);
      continue;
    }

    if (size === 0) {
      throw new Error(`Zero-byte file entry "${fullPath}" is forbidden in release archive.`);
    }
    const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    if (offset + paddedSize > tarBuf.byteLength) {
      throw new Error(`Truncated tar file payload for "${fullPath}" (expected ${size} bytes).`);
    }

    for (let pad = offset + size; pad < offset + paddedSize; pad += 1) {
      if (tarBuf[pad] !== 0) {
        throw new Error(`Non-zero padding byte found after payload of "${fullPath}".`);
      }
    }

    if (files.length > 0 && compareAscii(files[files.length - 1]!.path, fullPath) >= 0) {
      throw new Error(`File entries are not strictly ASCII-sorted at "${fullPath}".`);
    }

    const content = tarBuf.subarray(offset, offset + size);
    files.push({
      path: fullPath,
      content,
      rawBytes: size,
      sha256: sha256Hex(content),
    });
    offset += paddedSize;
  }

  if (!sawEof) {
    throw new Error('Tar archive is missing POSIX end-of-archive zero blocks.');
  }
  if (files.length === 0) {
    throw new Error('Archive contains 0 regular files.');
  }

  // Require exact parent-directory set equality (prevents phantom dirs, missing parent dirs, and file/dir collisions).
  const expectedDirs = deriveExpectedSortedDirs(files.map((f) => f.path));
  if (
    directories.length !== expectedDirs.length ||
    directories.some((dir, idx) => dir !== expectedDirs[idx])
  ) {
    throw new Error(
      `Archive directory table mismatch: found [${directories.join(', ')}], expected [${expectedDirs.join(', ')}].`,
    );
  }

  return { parsed: { directories, files }, uncompressedTarBytes: tarBuf.byteLength };
}

export function parseAndValidateDeterministicTarGz(
  gzBuffer: Buffer,
  maxUncompressedBytes: number = DEFAULT_MAX_UNCOMPRESSED_BYTES,
): ParsedDeterministicArchive {
  return parseAndValidateDeterministicTarGzInternal(gzBuffer, maxUncompressedBytes).parsed;
}

function assertNonNegSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer.`);
  }
  return value;
}

function assertNonNegFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite non-negative number.`);
  }
  return value;
}

function parseBuildManifestJson(rawJson: string, label: string): BuildManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    throw new Error(`${label} is not valid JSON: ${msg}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`${label} root must be a plain JSON object.`);
  }
  if (parsed['schemaVersion'] !== 1) {
    throw new Error(`${label} schemaVersion must be 1.`);
  }
  if (typeof parsed['packageName'] !== 'string' || parsed['packageName'].trim().length === 0) {
    throw new Error(`${label} missing valid packageName.`);
  }
  if (typeof parsed['packageVersion'] !== 'string' || parsed['packageVersion'].trim().length === 0) {
    throw new Error(`${label} missing valid packageVersion.`);
  }
  if (typeof parsed['viteVersion'] !== 'string' || parsed['viteVersion'].trim().length === 0) {
    throw new Error(`${label} missing valid viteVersion.`);
  }
  if (typeof parsed['phaserVersion'] !== 'string' || parsed['phaserVersion'].trim().length === 0) {
    throw new Error(`${label} missing valid phaserVersion.`);
  }
  if (parsed['base'] !== './') {
    throw new Error(`${label} base must be "./".`);
  }
  const rawEntry = parsed['entry'];
  if (!isPlainObject(rawEntry)) {
    throw new Error(`${label} missing valid entry object.`);
  }
  if (rawEntry['html'] !== 'index.html') {
    throw new Error(`${label} entry.html must be "index.html".`);
  }
  for (const field of ['scripts', 'stylesheets'] as const) {
    const arr = rawEntry[field];
    if (
      !isSafeArray(arr) ||
      arr.length === 0 ||
      !arr.every((item) => typeof item === 'string' && item.trim().length > 0)
    ) {
      throw new Error(`${label} entry.${field} must be a non-empty string array.`);
    }
  }
  if (
    typeof parsed['aggregateSha256'] !== 'string' ||
    !/^[0-9a-f]{64}$/.test(parsed['aggregateSha256'])
  ) {
    throw new Error(`${label} missing valid 64-hex aggregateSha256.`);
  }

  const rawFiles = parsed['files'];
  if (!isSafeArray(rawFiles) || rawFiles.length === 0) {
    throw new Error(`${label} missing non-empty files[] array.`);
  }
  for (let i = 0; i < rawFiles.length; i += 1) {
    const item: unknown = rawFiles[i];
    if (!isPlainObject(item)) {
      throw new Error(`${label} files[${i}] must be a plain object.`);
    }
    if (typeof item['path'] !== 'string' || item['path'].trim().length === 0) {
      throw new Error(`${label} files[${i}].path must be a non-empty string.`);
    }
    if (typeof item['kind'] !== 'string' || !VALID_ARTIFACT_KINDS.has(item['kind'])) {
      throw new Error(`${label} files[${i}].kind is invalid.`);
    }
    assertNonNegSafeInt(item['rawBytes'], `${label} files[${i}].rawBytes`);
    assertNonNegSafeInt(item['gzipBytes'], `${label} files[${i}].gzipBytes`);
    assertNonNegFiniteNumber(item['decimalKb'], `${label} files[${i}].decimalKb`);
    assertNonNegFiniteNumber(item['gzipDecimalKb'], `${label} files[${i}].gzipDecimalKb`);
    if (typeof item['sha256'] !== 'string' || !/^[0-9a-f]{64}$/.test(item['sha256'])) {
      throw new Error(`${label} files[${i}].sha256 must be a 64-char lowercase hex string.`);
    }
  }

  const rawTotals = parsed['totals'];
  if (!isPlainObject(rawTotals)) {
    throw new Error(`${label} missing totals object.`);
  }
  assertNonNegSafeInt(rawTotals['fileCount'], `${label} totals.fileCount`);
  assertNonNegSafeInt(rawTotals['rawBytes'], `${label} totals.rawBytes`);
  assertNonNegFiniteNumber(rawTotals['decimalKb'], `${label} totals.decimalKb`);
  assertNonNegSafeInt(rawTotals['gzipBytes'], `${label} totals.gzipBytes`);
  assertNonNegFiniteNumber(rawTotals['gzipDecimalKb'], `${label} totals.gzipDecimalKb`);
  assertNonNegSafeInt(rawTotals['jsRawBytes'], `${label} totals.jsRawBytes`);
  assertNonNegSafeInt(rawTotals['jsGzipBytes'], `${label} totals.jsGzipBytes`);
  assertNonNegSafeInt(rawTotals['cssRawBytes'], `${label} totals.cssRawBytes`);
  assertNonNegSafeInt(rawTotals['cssGzipBytes'], `${label} totals.cssGzipBytes`);
  assertNonNegSafeInt(rawTotals['htmlRawBytes'], `${label} totals.htmlRawBytes`);
  assertNonNegSafeInt(rawTotals['htmlGzipBytes'], `${label} totals.htmlGzipBytes`);

  return parsed as unknown as BuildManifest;
}

interface ActualFileInfo {
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly sha256: string;
  readonly kind: ArtifactKind;
}

function buildActualFileMap(
  entries: readonly { readonly path: string; readonly content: Buffer; readonly sha256?: string }[],
): Map<string, ActualFileInfo> {
  const map = new Map<string, ActualFileInfo>();
  for (const entry of entries) {
    map.set(entry.path, {
      rawBytes: entry.content.byteLength,
      gzipBytes:
        entry.path === BUILD_MANIFEST_FILENAME
          ? 0
          : zlib.gzipSync(entry.content, { level: 9 }).byteLength,
      sha256: entry.sha256 ?? sha256Hex(entry.content),
      kind: classifyArtifactKind(entry.path),
    });
  }
  return map;
}

function buildRecomputedBudgetManifest(
  manifest: BuildManifest,
  actualFiles: ReadonlyMap<string, ActualFileInfo>,
): BuildManifest {
  const sortedPaths = Array.from(actualFiles.keys())
    .filter((p) => p !== BUILD_MANIFEST_FILENAME)
    .sort(compareAscii);

  let totalRaw = 0;
  let totalGzip = 0;
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  let htmlRaw = 0;
  let htmlGzip = 0;

  const recomputedFiles: BuildManifest['files'][number][] = [];
  for (const filePath of sortedPaths) {
    const actual = actualFiles.get(filePath)!;
    totalRaw += actual.rawBytes;
    totalGzip += actual.gzipBytes;
    if (actual.kind === 'js') {
      jsRaw += actual.rawBytes;
      jsGzip += actual.gzipBytes;
    } else if (actual.kind === 'css') {
      cssRaw += actual.rawBytes;
      cssGzip += actual.gzipBytes;
    } else if (actual.kind === 'html') {
      htmlRaw += actual.rawBytes;
      htmlGzip += actual.gzipBytes;
    }
    recomputedFiles.push({
      path: filePath,
      kind: actual.kind,
      rawBytes: actual.rawBytes,
      decimalKb: toDecimalKb(actual.rawBytes),
      gzipBytes: actual.gzipBytes,
      gzipDecimalKb: toDecimalKb(actual.gzipBytes),
      sha256: actual.sha256,
    });
  }

  return {
    ...manifest,
    files: recomputedFiles,
    totals: {
      fileCount: recomputedFiles.length,
      rawBytes: totalRaw,
      decimalKb: toDecimalKb(totalRaw),
      gzipBytes: totalGzip,
      gzipDecimalKb: toDecimalKb(totalGzip),
      jsRawBytes: jsRaw,
      jsGzipBytes: jsGzip,
      cssRawBytes: cssRaw,
      cssGzipBytes: cssGzip,
      htmlRawBytes: htmlRaw,
      htmlGzipBytes: htmlGzip,
    },
  };
}

function verifyFilesAgainstBuildManifest(
  manifest: BuildManifest,
  actualFiles: ReadonlyMap<string, ActualFileInfo>,
  errors: string[],
): void {
  const manifestPaths = new Set<string>();
  const aggregateLines: string[] = [];
  let prevPath: string | null = null;

  let calcRaw = 0;
  let calcGzip = 0;
  let calcJsRaw = 0;
  let calcJsGzip = 0;
  let calcCssRaw = 0;
  let calcCssGzip = 0;
  let calcHtmlRaw = 0;
  let calcHtmlGzip = 0;

  for (const entry of manifest.files) {
    if (prevPath !== null && compareAscii(prevPath, entry.path) >= 0) {
      errors.push(`build-manifest.json files[] is not strictly ASCII-sorted at "${entry.path}".`);
    }
    prevPath = entry.path;

    if (entry.path.toLowerCase() === BUILD_MANIFEST_FILENAME) {
      errors.push(`build-manifest.json files[] must not list "${entry.path}".`);
      continue;
    }
    if (manifestPaths.has(entry.path)) {
      errors.push(`build-manifest.json contains duplicate file path "${entry.path}".`);
      continue;
    }
    manifestPaths.add(entry.path);
    const actual = actualFiles.get(entry.path);
    if (actual === undefined) {
      errors.push(`File declared in build-manifest.json is missing: "${entry.path}".`);
      continue;
    }
    if (actual.kind !== entry.kind) {
      errors.push(`Artifact kind mismatch for "${entry.path}": manifest=${entry.kind}, actual=${actual.kind}.`);
    }
    if (actual.rawBytes !== entry.rawBytes) {
      errors.push(
        `Byte size mismatch for "${entry.path}": manifest=${entry.rawBytes}, actual=${actual.rawBytes}.`,
      );
    }
    if (actual.gzipBytes !== entry.gzipBytes) {
      errors.push(
        `Gzip9 byte size mismatch for "${entry.path}": manifest=${entry.gzipBytes}, actual=${actual.gzipBytes}.`,
      );
    }
    const expectedDecimalKb = toDecimalKb(actual.rawBytes);
    if (entry.decimalKb !== expectedDecimalKb) {
      errors.push(
        `decimalKb mismatch for "${entry.path}": manifest=${entry.decimalKb}, actual=${expectedDecimalKb}.`,
      );
    }
    const expectedGzipDecimalKb = toDecimalKb(actual.gzipBytes);
    if (entry.gzipDecimalKb !== expectedGzipDecimalKb) {
      errors.push(
        `gzipDecimalKb mismatch for "${entry.path}": manifest=${entry.gzipDecimalKb}, actual=${expectedGzipDecimalKb}.`,
      );
    }
    if (actual.sha256 !== entry.sha256) {
      errors.push(
        `SHA-256 mismatch for "${entry.path}": manifest=${entry.sha256}, actual=${actual.sha256}.`,
      );
    }

    calcRaw += actual.rawBytes;
    calcGzip += actual.gzipBytes;
    if (actual.kind === 'js') {
      calcJsRaw += actual.rawBytes;
      calcJsGzip += actual.gzipBytes;
    } else if (actual.kind === 'css') {
      calcCssRaw += actual.rawBytes;
      calcCssGzip += actual.gzipBytes;
    } else if (actual.kind === 'html') {
      calcHtmlRaw += actual.rawBytes;
      calcHtmlGzip += actual.gzipBytes;
    }

    aggregateLines.push(`${entry.path}\0${actual.rawBytes}\0${actual.sha256}\n`);
  }

  for (const actualPath of Array.from(actualFiles.keys()).sort(compareAscii)) {
    if (actualPath === BUILD_MANIFEST_FILENAME) {
      continue;
    }
    if (!manifestPaths.has(actualPath)) {
      errors.push(`Untracked file not declared in build-manifest.json: "${actualPath}".`);
    }
  }

  const checkTotal = (name: string, expected: number, actual: number): void => {
    if (expected !== actual) {
      errors.push(`build-manifest.json totals.${name} mismatch: manifest=${expected}, actual=${actual}.`);
    }
  };
  checkTotal('fileCount', manifest.totals.fileCount, manifest.files.length);
  checkTotal('rawBytes', manifest.totals.rawBytes, calcRaw);
  checkTotal('decimalKb', manifest.totals.decimalKb, toDecimalKb(calcRaw));
  checkTotal('gzipBytes', manifest.totals.gzipBytes, calcGzip);
  checkTotal('gzipDecimalKb', manifest.totals.gzipDecimalKb, toDecimalKb(calcGzip));
  checkTotal('jsRawBytes', manifest.totals.jsRawBytes, calcJsRaw);
  checkTotal('jsGzipBytes', manifest.totals.jsGzipBytes, calcJsGzip);
  checkTotal('cssRawBytes', manifest.totals.cssRawBytes, calcCssRaw);
  checkTotal('cssGzipBytes', manifest.totals.cssGzipBytes, calcCssGzip);
  checkTotal('htmlRawBytes', manifest.totals.htmlRawBytes, calcHtmlRaw);
  checkTotal('htmlGzipBytes', manifest.totals.htmlGzipBytes, calcHtmlGzip);

  const computedAggregate = sha256Hex(aggregateLines.join(''));
  if (computedAggregate !== manifest.aggregateSha256) {
    errors.push(
      `aggregateSha256 mismatch: manifest=${manifest.aggregateSha256}, computed=${computedAggregate}.`,
    );
  }
}

function verifyManifestEntryParity(
  manifest: BuildManifest,
  actualFiles: ReadonlyMap<string, ActualFileInfo>,
  expectedScripts: ReadonlySet<string>,
  expectedStylesheets: ReadonlySet<string>,
  errors: string[],
): void {
  const checkEntryList = (
    field: 'scripts' | 'stylesheets',
    rawRefs: readonly string[],
    expectedKind: ArtifactKind,
    expectedSet: ReadonlySet<string>,
  ): void => {
    const seen = new Set<string>();
    for (const rawRef of rawRefs) {
      if (rawRef.trim() !== rawRef || !rawRef.startsWith('./assets/')) {
        errors.push(
          `build-manifest.json entry.${field} reference "${rawRef}" must be a clean "./assets/..." relative path.`,
        );
      }
      const norm = normalizeLeadingDotSlash(rawRef.trim());
      if (seen.has(norm)) {
        errors.push(`build-manifest.json entry.${field} contains duplicate entry "${rawRef}".`);
        continue;
      }
      seen.add(norm);
      const actual = actualFiles.get(norm);
      if (actual === undefined) {
        errors.push(`build-manifest.json entry.${field} references missing file "${rawRef}".`);
      } else if (actual.kind !== expectedKind) {
        errors.push(
          `build-manifest.json entry.${field} "${rawRef}" has artifact kind "${actual.kind}", expected "${expectedKind}".`,
        );
      }
      if (expectedSet.size > 0 && !expectedSet.has(norm)) {
        errors.push(
          `build-manifest.json entry.${field} declares "${rawRef}" which is not declared by index.html / .vite/manifest.json.`,
        );
      }
    }
    for (const exp of expectedSet) {
      if (!seen.has(exp)) {
        errors.push(
          `build-manifest.json entry.${field} is missing required entry "${exp}".`,
        );
      }
    }
  };

  checkEntryList('scripts', manifest.entry.scripts, 'js', expectedScripts);
  checkEntryList('stylesheets', manifest.entry.stylesheets, 'css', expectedStylesheets);
}

function toAsciiLower(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : input[i]!;
  }
  return out;
}

function splitHtmlAsciiWhitespace(input: string): string[] {
  return input.split(/[\t\n\f\r ]+/).filter((t) => t.length > 0);
}

interface ArchivedEntrySets {
  readonly expectedEntryScripts: ReadonlySet<string>;
  readonly expectedEntryCss: ReadonlySet<string>;
  readonly invalidUtf8Paths: ReadonlySet<string>;
}

function verifyArchivedReleaseIntegrity(
  byPath: ReadonlyMap<string, ParsedTarFileEntry>,
  errors: string[],
): ArchivedEntrySets {
  // 1. Reject sourcemaps anywhere in archive.
  for (const filePath of byPath.keys()) {
    if (filePath.toLowerCase().endsWith('.map')) {
      errors.push(`Archived sourcemap file is forbidden in release archive: "${filePath}".`);
    }
  }

  // 2. Validate archived .vite/manifest.json structure and internal references.
  const invalidUtf8Paths = new Set<string>();
  const viteManifestEntry = byPath.get('.vite/manifest.json');
  let viteManifestObj: Readonly<Record<string, unknown>> | null = null;
  if (viteManifestEntry !== undefined) {
    let viteManifestRaw: string | null = null;
    try {
      viteManifestRaw = decodeStrictUtf8(viteManifestEntry.content, 'Archived .vite/manifest.json');
    } catch (err: unknown) {
      const msg = formatSafeUnknownError(err);
      invalidUtf8Paths.add('.vite/manifest.json');
      errors.push(msg);
    }
    if (viteManifestRaw !== null) {
      try {
        const parsed: unknown = JSON.parse(viteManifestRaw);
        if (!isPlainObject(parsed)) {
          errors.push('Archived .vite/manifest.json root must be a plain JSON object.');
        } else {
          viteManifestObj = parsed;
        }
      } catch (err: unknown) {
        const msg = formatSafeUnknownError(err);
        errors.push(`Archived .vite/manifest.json is not valid JSON: ${msg}`);
      }
    }
  }

  const expectedEntryScripts = new Set<string>();
  const expectedEntryCss = new Set<string>();
  const allowedPreloadFiles = new Set<string>();

  if (viteManifestObj !== null) {
    const htmlEntry = hasOwn(viteManifestObj, 'index.html') ? viteManifestObj['index.html'] : undefined;
    if (!isPlainObject(htmlEntry)) {
      errors.push('Archived .vite/manifest.json is missing required "index.html" entry.');
    } else {
      if (htmlEntry['isEntry'] !== true) {
        errors.push('Archived .vite/manifest.json "index.html" entry must have isEntry === true.');
      }
      if (typeof htmlEntry['file'] === 'string' && htmlEntry['file'].trim().length > 0) {
        expectedEntryScripts.add(normalizeLeadingDotSlash(htmlEntry['file']));
      } else {
        errors.push('Archived .vite/manifest.json "index.html" entry missing valid "file".');
      }
      if (isSafeArray(htmlEntry['css'])) {
        for (const cssItem of htmlEntry['css']) {
          if (typeof cssItem === 'string' && cssItem.trim().length > 0) {
            expectedEntryCss.add(normalizeLeadingDotSlash(cssItem));
          }
        }
      }

      // Collect transitive static import CSS & allowed modulepreload chunks in O(N) via index cursor.
      const visited = new Set<string>(['index.html']);
      const queue: string[] = isSafeArray(htmlEntry['imports'])
        ? htmlEntry['imports'].filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        : [];
      for (let queueHead = 0; queueHead < queue.length; queueHead += 1) {
        const key = queue[queueHead];
        if (key === undefined || visited.has(key)) {
          continue;
        }
        visited.add(key);
        const chunk = hasOwn(viteManifestObj, key) ? viteManifestObj[key] : undefined;
        if (!isPlainObject(chunk)) {
          continue;
        }
        const impFile = chunk['file'];
        if (typeof impFile === 'string' && impFile.trim().length > 0) {
          allowedPreloadFiles.add(normalizeLeadingDotSlash(impFile));
        }
        if (isSafeArray(chunk['css'])) {
          for (const cssItem of chunk['css']) {
            if (typeof cssItem === 'string' && cssItem.trim().length > 0) {
              expectedEntryCss.add(normalizeLeadingDotSlash(cssItem));
            }
          }
        }
        if (isSafeArray(chunk['imports'])) {
          for (const nextKey of chunk['imports']) {
            if (typeof nextKey === 'string' && nextKey.trim().length > 0 && !visited.has(nextKey)) {
              queue.push(nextKey);
            }
          }
        }
      }

      if (expectedEntryCss.size < 1) {
        errors.push(
          'Archived .vite/manifest.json "index.html" entry must declare at least 1 CSS file (directly or via statically imported chunks).',
        );
      }
    }

    for (const [chunkKey, rawChunk] of Object.entries(viteManifestObj)) {
      if (!isPlainObject(rawChunk)) {
        errors.push(`Archived .vite/manifest.json entry "${chunkKey}" must be a plain object.`);
        continue;
      }
      const chunkFile = rawChunk['file'];
      if (typeof chunkFile !== 'string' || chunkFile.trim().length === 0) {
        errors.push(`Archived .vite/manifest.json entry "${chunkKey}" missing valid "file".`);
      } else {
        const normChunkFile = normalizeLeadingDotSlash(chunkFile);
        if (!byPath.has(normChunkFile)) {
          errors.push(`Archived .vite/manifest.json[${chunkKey}].file "${chunkFile}" is missing from archive.`);
        }
      }
      for (const arrayField of ['css', 'assets'] as const) {
        const val = rawChunk[arrayField];
        if (val === undefined) continue;
        if (!isSafeArray(val)) {
          errors.push(`Archived .vite/manifest.json[${chunkKey}].${arrayField} must be an array.`);
          continue;
        }
        for (const item of val) {
          if (typeof item !== 'string' || !byPath.has(normalizeLeadingDotSlash(item))) {
            errors.push(`Archived .vite/manifest.json[${chunkKey}].${arrayField} references missing "${formatUntrustedValue(item)}".`);
          }
        }
      }
      for (const impField of ['imports', 'dynamicImports'] as const) {
        const val = rawChunk[impField];
        if (val === undefined) continue;
        if (!isSafeArray(val)) {
          errors.push(`Archived .vite/manifest.json[${chunkKey}].${impField} must be an array.`);
          continue;
        }
        for (const depKey of val) {
          if (typeof depKey !== 'string' || !hasOwn(viteManifestObj, depKey)) {
            errors.push(`Archived .vite/manifest.json[${chunkKey}].${impField} references missing chunk "${formatUntrustedValue(depKey)}".`);
          }
        }
      }
    }
  }

  // 3. Validate archived index.html relative ./assets/ refs & bidirectional parity with .vite/manifest.json.
  // Reuses the battle-tested WHATWG HTML5 O(N) state-machine scanner from build.ts (single source of truth).
  const cachedHtmlTags = new Map<string, readonly HtmlStartTag[]>();
  const indexHtmlEntry = byPath.get('index.html');
  if (indexHtmlEntry !== undefined) {
    let html: string | null = null;
    try {
      html = decodeStrictUtf8(indexHtmlEntry.content, 'Archived index.html');
    } catch (err: unknown) {
      const msg = formatSafeUnknownError(err);
      invalidUtf8Paths.add('index.html');
      errors.push(msg);
    }
    if (html !== null) {
      const scanRes = scanHtmlStartTags(html);
      for (const syntaxErr of scanRes.syntaxErrors) {
        errors.push(`Archived ${syntaxErr}`);
      }
      const tags = scanRes.tags;
      cachedHtmlTags.set('index.html', tags);

      const htmlScripts = new Set<string>();
      const htmlStylesheets = new Set<string>();
      const htmlModulePreloads = new Set<string>();
      const seenForbiddenTags = new Set<string>();

      for (const tag of tags) {
      if (FORBIDDEN_RELEASE_HTML_TAGS.has(tag.tagName)) {
        if (!seenForbiddenTags.has(tag.tagName)) {
          seenForbiddenTags.add(tag.tagName);
          errors.push(`Archived index.html must not contain forbidden <${tag.tagName}> tag.`);
        }
        continue;
      }
      if (tag.tagName === 'script') {
        const srcValues = tag.attrEntries.filter((a) => a.name === 'src').map((a) => a.value);
        if (srcValues.length > 1) {
          errors.push('Archived index.html contains duplicate src attribute on <script>.');
        }
        for (const src of srcValues) {
          if (!src.startsWith('./assets/')) {
            errors.push(`Archived index.html <script src> must start with "./assets/": "${src}".`);
          } else {
            const norm = normalizeLeadingDotSlash(src);
            if (htmlScripts.has(norm)) {
              errors.push(`Archived index.html contains duplicate <script src="${src}">.`);
            }
            htmlScripts.add(norm);
            if (!byPath.has(norm)) {
              errors.push(`Archived index.html references missing script "${src}".`);
            }
          }
        }
        continue;
      }
      if (tag.tagName === 'link') {
        // HTML5 §2.3.2: rel tokens split strictly on ASCII whitespace (never Unicode NBSP \u00A0).
        const relValues = tag.attrEntries
          .filter((a) => a.name === 'rel')
          .map((a) => toAsciiLower(a.value));
        const hrefValues = tag.attrEntries.filter((a) => a.name === 'href').map((a) => a.value);
        const imageSrcsetValues = tag.attrEntries
          .filter((a) => a.name === 'imagesrcset')
          .map((a) => a.value);
        if (relValues.length > 1) {
          errors.push('Archived index.html contains duplicate rel attribute on <link>.');
        }
        if (hrefValues.length > 1) {
          errors.push('Archived index.html contains duplicate href attribute on <link>.');
        }
        for (const relVal of relValues) {
          if (relVal.includes('&')) {
            errors.push(`Archived index.html forbids HTML character entity in <link rel="${relVal}">.`);
          }
        }
        for (const rawSet of imageSrcsetValues) {
          const candidates = rawSet
            .split(',')
            .map((entry) => entry.replace(/^[\t\n\f\r ]+/, '').split(/[\t\n\f\r ]+/)[0] ?? '')
            .filter((token) => token.length > 0);
          if (candidates.length === 0) {
            errors.push('Archived index.html <link imagesrcset> must not be empty.');
          }
          for (const candidateUrl of candidates) {
            if (!candidateUrl.startsWith('./assets/')) {
              errors.push(
                `Archived index.html <link imagesrcset> must start with "./assets/": "${candidateUrl}".`,
              );
            } else {
              const norm = normalizeLeadingDotSlash(candidateUrl);
              if (!byPath.has(norm)) {
                errors.push(`Archived index.html references missing imagesrcset asset "${candidateUrl}".`);
              }
            }
          }
        }
        const relRaw = relValues[0] ?? '';
        const relTokens = splitHtmlAsciiWhitespace(relRaw);
        const isPureIcon =
          relValues.length === 1 &&
          relTokens.includes('icon') &&
          relTokens.every((t) => t === 'icon' || t === 'shortcut');
        for (const href of hrefValues) {
          if (/^data:/i.test(href)) {
            if (!isPureIcon) {
              errors.push(`Archived index.html forbids data: URI on non-icon <link rel="${relRaw}">.`);
            }
            continue;
          }
          if (!href.startsWith('./assets/')) {
            errors.push(`Archived index.html <link href> must start with "./assets/": "${href}".`);
            continue;
          }
          const norm = normalizeLeadingDotSlash(href);
          if (!byPath.has(norm)) {
            errors.push(`Archived index.html references missing link asset "${href}".`);
          }
          if (relTokens.includes('stylesheet')) {
            if (htmlStylesheets.has(norm)) {
              errors.push(`Archived index.html contains duplicate stylesheet link "${href}".`);
            }
            htmlStylesheets.add(norm);
          }
          if (relTokens.includes('modulepreload')) {
            if (htmlModulePreloads.has(norm)) {
              errors.push(`Archived index.html contains duplicate modulepreload link "${href}".`);
            }
            htmlModulePreloads.add(norm);
          }
        }
        continue;
      }

      // Reject root-absolute /assets/ references on any other HTML element (e.g., <img src="/assets/...">).
      for (const attr of tag.attrEntries) {
        if (attr.name !== 'src' && attr.name !== 'href') {
          continue;
        }
        if (/^[\t\n\f\r ]*\/assets\//i.test(attr.value)) {
          errors.push(
            `Archived index.html <${tag.tagName} ${attr.name}> must not use root-absolute "/assets/" path: "${attr.value}".`,
          );
        }
      }
    }
    if (htmlScripts.size < 1) {
      errors.push('Archived index.html must reference at least 1 script asset.');
    }
    if (htmlStylesheets.size < 1) {
      errors.push('Archived index.html must reference at least 1 stylesheet asset.');
    }
    if (viteManifestObj !== null) {
      for (const expScript of expectedEntryScripts) {
        if (!htmlScripts.has(expScript)) {
          errors.push(`Archived index.html is missing manifest entry script "${expScript}".`);
        }
      }
      for (const actualScript of htmlScripts) {
        if (!expectedEntryScripts.has(actualScript)) {
          errors.push(`Archived index.html references undeclared script "${actualScript}" not in .vite/manifest.json.`);
        }
      }
      for (const expCss of expectedEntryCss) {
        if (!htmlStylesheets.has(expCss)) {
          errors.push(`Archived index.html is missing manifest stylesheet "${expCss}".`);
        }
      }
      for (const actualCss of htmlStylesheets) {
        if (!expectedEntryCss.has(actualCss)) {
          errors.push(`Archived index.html references undeclared stylesheet "${actualCss}" not in .vite/manifest.json.`);
        }
      }
      for (const preload of htmlModulePreloads) {
        if (!allowedPreloadFiles.has(preload)) {
          errors.push(`Archived index.html modulepreload "${preload}" is not declared in .vite/manifest.json "index.html" imports.`);
        }
      }
    }
    }
  }

  // 4. Offline external-URL audit across all non-license archived text files (shared single source of truth).
  for (const [relPosix, entry] of byPath.entries()) {
    const lowerRel = relPosix.toLowerCase();
    if (lowerRel === '.vite/license.md') {
      continue;
    }
    const ext = path.extname(lowerRel);
    if (!ARCHIVE_TEXT_EXTENSIONS.has(ext)) {
      continue;
    }
    if (invalidUtf8Paths.has(relPosix)) {
      continue;
    }
    let content: string;
    try {
      content = decodeStrictUtf8(entry.content, `Archived "${relPosix}"`);
    } catch (err: unknown) {
      const msg = formatSafeUnknownError(err);
      invalidUtf8Paths.add(relPosix);
      errors.push(msg);
      continue;
    }
    const scanResult = scanArtifactExternalUrls({
      relPosixPath: relPosix,
      content,
      cachedHtmlTags: cachedHtmlTags.get(relPosix),
    });
    for (const finding of scanResult.findings) {
      if (finding.kind === 'external-url') {
        errors.push(`Archived "${relPosix}": disallowed external URL "${finding.value}".`);
      } else if (finding.kind === 'css-proto-rel') {
        errors.push(`Archived "${relPosix}": disallowed CSS protocol-relative reference "${finding.value}".`);
      } else if (finding.kind === 'html-proto-rel') {
        errors.push(`Archived "${relPosix}": disallowed protocol-relative reference "${finding.value}".`);
      } else {
        errors.push(`Archived "${relPosix}": ${finding.value}`);
      }
    }
  }

  return {
    expectedEntryScripts,
    expectedEntryCss,
    invalidUtf8Paths,
  };
}

function collectRegularDistEntries(
  distDir: string,
  maxTotalBytes: number = DEFAULT_MAX_UNCOMPRESSED_BYTES,
): TarInputEntry[] {
  const resolvedDist = path.resolve(distDir);
  const out: TarInputEntry[] = [];
  let cumulativeBytes = 0;

  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => compareAscii(a.name, b.name));
    for (const entry of entries) {
      const absPath = path.join(currentDir, entry.name);
      const stat = fs.lstatSync(absPath, { bigint: true });
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink is forbidden inside dist directory: "${toPosixRelative(resolvedDist, absPath)}".`);
      }
      if (stat.isDirectory()) {
        walk(absPath);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error(`Non-regular entry is forbidden inside dist directory: "${toPosixRelative(resolvedDist, absPath)}".`);
      }
      const relPosix = toPosixRelative(resolvedDist, absPath);
      const remainingBytes = maxTotalBytes - cumulativeBytes;
      const preSize = Number(stat.size);
      if (!Number.isSafeInteger(preSize) || preSize < 0 || preSize > remainingBytes) {
        throw new Error(
          `Build output directory "${resolvedDist}" total payload (${cumulativeBytes + (Number.isSafeInteger(preSize) ? preSize : maxTotalBytes + 1)} B) exceeds safety cap (${maxTotalBytes} B).`,
        );
      }
      const readRes = readRegularFileSafeBoundedShared({
        filePath: absPath,
        maxBytes: remainingBytes,
        minBytes: 0,
        label: `Build output file "${relPosix}"`,
        expectedStat: stat,
      });
      if (!readRes.ok) {
        throw new Error(readRes.error);
      }
      const content = readRes.buffer;
      cumulativeBytes += content.byteLength;
      if (cumulativeBytes > maxTotalBytes) {
        throw new Error(
          `Build output directory "${resolvedDist}" total payload (${cumulativeBytes} B) exceeds safety cap (${maxTotalBytes} B).`,
        );
      }
      out.push({
        path: relPosix,
        content,
      });
    }
  };

  walk(resolvedDist);
  out.sort((a, b) => compareAscii(a.path, b.path));
  return out;
}

export function formatSha256FileLine(archiveSha256: string, archiveBasename: string): string {
  return `${archiveSha256}  ${archiveBasename}\n`;
}

export function parseSha256FileContent(
  raw: string,
): { readonly sha256: string; readonly filename: string } | null {
  if (typeof raw !== 'string' || raw.includes('\r') || !raw.endsWith('\n')) {
    return null;
  }
  const body = raw.slice(0, -1);
  if (body.length === 0 || body.includes('\n')) {
    return null;
  }
  const match = /^([0-9a-f]{64})  ([^\x00-\x1f\x7f/\\]+)$/.exec(body);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return null;
  }
  const filename = match[2];
  if (filename === '.' || filename === '..' || filename.trim() !== filename) {
    return null;
  }
  return {
    sha256: match[1],
    filename,
  };
}

export function packReleaseArchive(options: {
  readonly distDir: string;
  readonly outDir?: string | null;
  readonly outFile?: string | null;
  readonly expectedAggregateSha256?: string | null;
  readonly repoRoot?: string;
}): ReleasePackReport {
  const start = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid pack options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const rawRepoRootInput: unknown = safeReadProp(rawOptions, 'repoRoot', 'pack options.repoRoot');
  const resolvedRepoRoot = resolveSafePackRepoRoot(
    rawRepoRootInput !== undefined ? rawRepoRootInput : REPO_ROOT,
  );

  const rawDistDir: unknown = safeReadProp(rawOptions, 'distDir', 'pack options.distDir');
  if (
    typeof rawDistDir !== 'string' ||
    rawDistDir.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawDistDir)
  ) {
    throw new Error(
      `Invalid distDir "${formatUntrustedValue(rawDistDir)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  assertSafeWindowsPathSegments(rawDistDir, rawDistDir, 'distDir');
  const resolvedDistDir = path.resolve(resolvedRepoRoot, rawDistDir);
  assertSafeWindowsPathSegments(resolvedDistDir, rawDistDir, 'distDir');

  const rawOutFileInput: unknown = safeReadProp(rawOptions, 'outFile', 'pack options.outFile');
  const rawOutDirInput: unknown = safeReadProp(rawOptions, 'outDir', 'pack options.outDir');
  const rawExpectedAggregateSha256: unknown = safeReadProp(
    rawOptions,
    'expectedAggregateSha256',
    'pack options.expectedAggregateSha256',
  );

  let preResolvedOutFile: string | null = null;
  let preResolvedOutDir: string | null = null;
  if (
    rawOutFileInput !== undefined &&
    rawOutFileInput !== null &&
    rawOutDirInput !== undefined &&
    rawOutDirInput !== null
  ) {
    throw new Error('Options outDir and outFile are mutually exclusive.');
  }
  if (
    rawExpectedAggregateSha256 !== undefined &&
    rawExpectedAggregateSha256 !== null &&
    typeof rawExpectedAggregateSha256 !== 'string'
  ) {
    throw new Error(
      `Invalid expectedAggregateSha256 "${formatUntrustedValue(rawExpectedAggregateSha256)}" (expected 64-character lowercase hex string).`,
    );
  }
  const validatedExpectedAggregateSha256: string | null =
    rawExpectedAggregateSha256 !== undefined && rawExpectedAggregateSha256 !== null
      ? rawExpectedAggregateSha256
      : null;
  if (rawOutFileInput !== undefined && rawOutFileInput !== null) {
    if (
      typeof rawOutFileInput !== 'string' ||
      rawOutFileInput.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawOutFileInput)
    ) {
      throw new Error(
        `Invalid outFile "${formatUntrustedValue(rawOutFileInput)}" (expected non-empty ".tar.gz" file path without NUL or ASCII control characters).`,
      );
    }
    assertRawArchiveOutNotDirPath(rawOutFileInput);
    assertSafeWindowsPathPrefix(rawOutFileInput, rawOutFileInput, 'outFile');
    const resolvedOutFile = path.resolve(resolvedRepoRoot, rawOutFileInput);
    assertValidArchiveFilename(path.basename(resolvedOutFile));
    assertSafeWindowsPathSegments(rawOutFileInput, rawOutFileInput, 'outFile');
    assertSafeWindowsPathSegments(resolvedOutFile, rawOutFileInput, 'outFile');
    preResolvedOutFile = resolvedOutFile;
  } else if (rawOutDirInput !== undefined && rawOutDirInput !== null) {
    if (
      typeof rawOutDirInput !== 'string' ||
      rawOutDirInput.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawOutDirInput)
    ) {
      throw new Error(
        `Invalid outDir "${formatUntrustedValue(rawOutDirInput)}" (expected non-empty directory path without NUL or ASCII control characters).`,
      );
    }
    assertSafeWindowsPathSegments(rawOutDirInput, rawOutDirInput, 'outDir');
    const resolvedOutDir = path.resolve(resolvedRepoRoot, rawOutDirInput);
    assertSafeWindowsPathSegments(resolvedOutDir, rawOutDirInput, 'outDir');
    preResolvedOutDir = resolvedOutDir;
  }

  const distAncestorCheck = findForbiddenSymlinkAncestor(resolvedDistDir);
  if (distAncestorCheck.kind === 'symlink') {
    throw new Error(
      `Build output directory "${resolvedDistDir}" traverses forbidden symlink ancestor "${distAncestorCheck.ancestor}".`,
    );
  }
  if (distAncestorCheck.kind === 'error') {
    throw new Error(
      `Failed to inspect build output ancestor "${distAncestorCheck.ancestor}": ${distAncestorCheck.message}`,
    );
  }

  let distLstat: fs.Stats;
  try {
    distLstat = fs.lstatSync(resolvedDistDir);
  } catch {
    throw new Error(`Build output directory does not exist: "${resolvedDistDir}".`);
  }
  if (distLstat.isSymbolicLink() || !distLstat.isDirectory()) {
    throw new Error(`Build output path must be a regular directory (not symlink): "${resolvedDistDir}".`);
  }
  const realDistDir = safeRealpath(resolvedDistDir);

  const verification = verifyBuildOutput(resolvedDistDir);
  if (!verification.ok) {
    throw new Error(
      `Refusing to pack invalid build output "${resolvedDistDir}":\n${verification.errors.join('\n')}`,
    );
  }

  const manifestDiskPath = path.join(resolvedDistDir, BUILD_MANIFEST_FILENAME);
  let manifestStat: fs.BigIntStats;
  try {
    manifestStat = fs.lstatSync(manifestDiskPath, { bigint: true });
  } catch {
    throw new Error(
      `Missing required "${BUILD_MANIFEST_FILENAME}" in "${resolvedDistDir}". Run "npm run build:release" first.`,
    );
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    throw new Error(`"${BUILD_MANIFEST_FILENAME}" must be a regular file.`);
  }
  const manifestPreSize = Number(manifestStat.size);
  if (!Number.isSafeInteger(manifestPreSize) || manifestPreSize <= 0 || manifestPreSize > 4 * 1024 * 1024) {
    throw new Error(
      `"${BUILD_MANIFEST_FILENAME}" size ${manifestStat.size.toString()} B is outside allowed bounds (1..4194304 B).`,
    );
  }
  const manifestReadRes = readRegularFileSafeBoundedShared({
    filePath: manifestDiskPath,
    maxBytes: 4 * 1024 * 1024,
    minBytes: 1,
    label: `"${BUILD_MANIFEST_FILENAME}"`,
    expectedStat: manifestStat,
  });
  if (!manifestReadRes.ok) {
    throw new Error(manifestReadRes.error);
  }
  const manifestBuf = manifestReadRes.buffer;
  const manifest = parseBuildManifestJson(
    decodeStrictUtf8(manifestBuf, `"${BUILD_MANIFEST_FILENAME}"`),
    BUILD_MANIFEST_FILENAME,
  );
  if (
    validatedExpectedAggregateSha256 !== null &&
    manifest.aggregateSha256 !== validatedExpectedAggregateSha256
  ) {
    throw new Error(
      `Packed build aggregateSha256 mismatch vs expected provenance: expected=${formatUntrustedValue(validatedExpectedAggregateSha256)}, manifest=${manifest.aggregateSha256}.`,
    );
  }

  const distEntries = collectRegularDistEntries(resolvedDistDir);
  const collectedManifestEntry = distEntries.find((entry) => entry.path === BUILD_MANIFEST_FILENAME);
  if (collectedManifestEntry === undefined || !collectedManifestEntry.content.equals(manifestBuf)) {
    throw new Error(
      `Refusing to pack release archive: "${BUILD_MANIFEST_FILENAME}" bytes changed on disk during pack.`,
    );
  }
  const actualFileMap = buildActualFileMap(distEntries);

  const integrityErrors: string[] = [];
  verifyFilesAgainstBuildManifest(manifest, actualFileMap, integrityErrors);
  verifyManifestEntryParity(
    manifest,
    actualFileMap,
    new Set(verification.scripts.map(normalizeLeadingDotSlash)),
    new Set(verification.stylesheets.map(normalizeLeadingDotSlash)),
    integrityErrors,
  );
  const budgetEval = evaluateBuildBudgets(manifest);
  if (!budgetEval.ok) {
    for (const v of budgetEval.violations) {
      integrityErrors.push(v.message);
    }
  }
  if (integrityErrors.length > 0) {
    throw new Error(`Refusing to pack inconsistent or over-budget dist:\n${integrityErrors.join('\n')}`);
  }

  const safePkgName = sanitizePackageSegment(manifest.packageName, 'packageName');
  const safePkgVer = sanitizePackageSegment(manifest.packageVersion, 'packageVersion');
  const defaultFilename = `${safePkgName}-${safePkgVer}.tar.gz`;

  let archivePath: string;
  if (preResolvedOutFile !== null) {
    const outBase = path.basename(preResolvedOutFile);
    const safeParent = assertSafeOutDir(path.dirname(preResolvedOutFile), resolvedRepoRoot);
    archivePath = path.join(safeParent, outBase);
  } else {
    assertValidArchiveFilename(defaultFilename);
    const targetOutDir = preResolvedOutDir ?? path.join(resolvedRepoRoot, '.vite', 'release');
    const safeOutDir = assertSafeOutDir(targetOutDir, resolvedRepoRoot);
    archivePath = path.join(safeOutDir, defaultFilename);
  }

  // Canonical containment check BEFORE mkdirSync so symlinked ancestors cannot redirect writes into distDir.
  const canonicalOutParentPre = resolveCanonicalThroughExistingAncestor(path.dirname(archivePath));
  if (isSameOrSubpath(realDistDir, canonicalOutParentPre)) {
    throw new Error(`Refusing to write release archive inside distDir "${realDistDir}".`);
  }

  const sha256FilePath = `${archivePath}.sha256`;

  // Build and self-validate the archive + checksum strictly in memory BEFORE touching disk.
  // Single deterministic gzip9 + single inflate round-trip + full offline URL & HTML5 audit.
  const gzBuffer = buildDeterministicTarGz(distEntries);
  const archiveSha256 = sha256Hex(gzBuffer);
  const sha256Text = formatSha256FileLine(archiveSha256, path.basename(archivePath));
  const parsedSelfSha = parseSha256FileContent(sha256Text);
  if (parsedSelfSha === null || parsedSelfSha.filename !== path.basename(archivePath)) {
    throw new Error(`Generated checksum line failed format validation for "${path.basename(archivePath)}".`);
  }
  const preCheckArchive = parseAndValidateDeterministicTarGz(gzBuffer);
  const preCheckByPath = new Map<string, ParsedTarFileEntry>();
  for (const f of preCheckArchive.files) {
    preCheckByPath.set(f.path, f);
  }
  const preCheckErrors: string[] = [];
  if (preCheckByPath.size !== distEntries.length) {
    preCheckErrors.push(
      `In-memory archive file count mismatch: packed=${preCheckByPath.size}, expected=${distEntries.length}.`,
    );
  } else {
    for (const distEntry of distEntries) {
      const archived = preCheckByPath.get(distEntry.path);
      const actualInfo = actualFileMap.get(distEntry.path);
      if (archived === undefined || actualInfo === undefined || archived.sha256 !== actualInfo.sha256) {
        preCheckErrors.push(`In-memory archive payload mismatch for "${distEntry.path}".`);
      }
    }
  }
  verifyArchivedReleaseIntegrity(preCheckByPath, preCheckErrors);
  if (preCheckErrors.length > 0) {
    throw new Error(`Pre-write archive integrity check failed:\n${preCheckErrors.join('\n')}`);
  }

  fs.mkdirSync(path.dirname(archivePath), { recursive: true });
  // Re-verify canonical containment AFTER mkdirSync.
  const canonicalOutParentPost = safeRealpath(path.dirname(archivePath));
  if (isSameOrSubpath(realDistDir, canonicalOutParentPost)) {
    throw new Error(`Refusing to write release archive inside distDir "${realDistDir}".`);
  }

  let archiveExisted = false;
  for (const targetFile of [archivePath, sha256FilePath]) {
    try {
      const existing = fs.lstatSync(targetFile);
      if (existing.isSymbolicLink() || !existing.isFile()) {
        throw new Error(`Refusing to overwrite symlink or non-regular entry at "${targetFile}".`);
      }
      if (targetFile === archivePath) {
        archiveExisted = true;
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }
  }

  // Rollback-safe atomic sibling temp writes + pair swap so failures never leave mismatched archive/.sha256 pairs.
  const outParentDir = path.dirname(archivePath);
  const nonce = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tmpArchivePath = path.join(outParentDir, `.tmp-pack-${nonce}.tar.gz`);
  const tmpShaPath = path.join(outParentDir, `.tmp-pack-${nonce}.sha256`);
  const bakArchivePath = path.join(outParentDir, `.tmp-pack-${nonce}.bak.tar.gz`);
  let movedExistingArchiveToBak = false;
  let movedTmpArchiveToTarget = false;

  try {
    fs.writeFileSync(tmpArchivePath, gzBuffer, { flag: 'wx' });
    fs.writeFileSync(tmpShaPath, sha256Text, { encoding: 'utf8', flag: 'wx' });
    if (archiveExisted) {
      fs.renameSync(archivePath, bakArchivePath);
      movedExistingArchiveToBak = true;
    }
    fs.renameSync(tmpArchivePath, archivePath);
    movedTmpArchiveToTarget = true;
    fs.renameSync(tmpShaPath, sha256FilePath);
    if (movedExistingArchiveToBak) {
      try {
        fs.rmSync(bakArchivePath, { force: true });
      } catch {
        // Best-effort cleanup of obsolete backup after atomic pair commit.
      }
    }
  } catch (err: unknown) {
    let restoredArchive = false;
    if (movedTmpArchiveToTarget) {
      if (movedExistingArchiveToBak) {
        try {
          fs.renameSync(bakArchivePath, archivePath);
          restoredArchive = true;
        } catch {
          try {
            fs.rmSync(archivePath, { force: true });
            fs.renameSync(bakArchivePath, archivePath);
            restoredArchive = true;
          } catch {
            // Preserve bakArchivePath on disk as last-resort recovery if rollback failed.
          }
        }
      } else {
        try {
          fs.rmSync(archivePath, { force: true });
        } catch {
          // Ignore cleanup error.
        }
      }
    } else if (movedExistingArchiveToBak) {
      try {
        fs.renameSync(bakArchivePath, archivePath);
        restoredArchive = true;
      } catch {
        // Preserve bakArchivePath if rollback failed.
      }
    }
    for (const leftover of [tmpArchivePath, tmpShaPath]) {
      try {
        fs.rmSync(leftover, { force: true });
      } catch {
        // Ignore cleanup error.
      }
    }
    if (restoredArchive) {
      try {
        fs.rmSync(bakArchivePath, { force: true });
      } catch {
        // Ignore cleanup error.
      }
    }
    throw err;
  }

  // Fast on-disk byte-for-byte confirmation against the already self-verified in-memory buffers
  // (avoids redundant re-inflation and duplicate level-9 per-file re-compression, while using
  // O_NOFOLLOW + fstatSync + bounded read to prevent post-write symlink swap or memory spikes).
  let writtenArchiveStat: fs.BigIntStats;
  try {
    writtenArchiveStat = fs.lstatSync(archivePath, { bigint: true });
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    throw new Error(`Post-pack verification failed: cannot inspect "${archivePath}": ${msg}`);
  }
  if (writtenArchiveStat.isSymbolicLink() || !writtenArchiveStat.isFile()) {
    throw new Error(`Post-pack verification failed: "${archivePath}" is not a regular file.`);
  }
  const diskArchiveRead = readRegularFileSafeBoundedShared({
    filePath: archivePath,
    maxBytes: gzBuffer.byteLength,
    minBytes: 1,
    label: `packed archive "${archivePath}"`,
    expectedStat: writtenArchiveStat,
  });
  if (!diskArchiveRead.ok) {
    throw new Error(`Post-pack verification failed: ${diskArchiveRead.error}`);
  }
  if (!diskArchiveRead.buffer.equals(gzBuffer)) {
    throw new Error(`Post-pack verification failed: on-disk "${archivePath}" bytes differ from verified buffer.`);
  }

  let writtenShaStat: fs.BigIntStats;
  try {
    writtenShaStat = fs.lstatSync(sha256FilePath, { bigint: true });
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    throw new Error(`Post-pack verification failed: cannot inspect "${sha256FilePath}": ${msg}`);
  }
  if (writtenShaStat.isSymbolicLink() || !writtenShaStat.isFile()) {
    throw new Error(`Post-pack verification failed: "${sha256FilePath}" is not a regular file.`);
  }
  const diskShaRead = readRegularFileSafeBoundedShared({
    filePath: sha256FilePath,
    maxBytes: MAX_SHA256_FILE_BYTES,
    minBytes: 1,
    label: `packed checksum "${sha256FilePath}"`,
    expectedStat: writtenShaStat,
  });
  if (!diskShaRead.ok) {
    throw new Error(`Post-pack verification failed: ${diskShaRead.error}`);
  }
  const diskShaText = decodeStrictUtf8(diskShaRead.buffer, `packed checksum "${sha256FilePath}"`);
  if (diskShaText !== sha256Text) {
    throw new Error(`Post-pack verification failed: on-disk "${sha256FilePath}" content differs from expected checksum.`);
  }

  return {
    ok: true,
    mode: 'pack',
    distDir: resolvedDistDir,
    archivePath,
    sha256FilePath,
    packageName: manifest.packageName,
    packageVersion: manifest.packageVersion,
    fileCount: distEntries.length,
    archiveBytes: gzBuffer.byteLength,
    archiveSha256,
    aggregateSha256: manifest.aggregateSha256,
    durationMs: roundMs(performance.now() - start),
    errors: [],
  };
}

function readRegularFileSafeBounded(params: {
  readonly filePath: string;
  readonly maxBytes: number;
  readonly fileKind: 'archive' | 'checksum';
}):
  | {
      readonly ok: true;
      readonly buffer: Buffer;
      readonly canonicalBasename: string;
      readonly casingWarning: string | null;
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly canonicalBasename: string | null;
      readonly casingWarning: string | null;
    } {
  const { filePath, maxBytes, fileKind } = params;
  const labelPrefix = fileKind === 'archive' ? 'Archive file' : 'Checksum file';
  const pathPrefix = fileKind === 'archive' ? 'Archive path' : 'Checksum file';

  let bigStat: fs.BigIntStats;
  try {
    bigStat = fs.lstatSync(filePath, { bigint: true });
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      error: `Failed to read ${fileKind === 'archive' ? 'archive' : 'checksum file'} "${filePath}": ${msg}`,
      canonicalBasename: null,
      casingWarning: null,
    };
  }
  if (bigStat.isSymbolicLink() || !bigStat.isFile()) {
    return {
      ok: false,
      error:
        fileKind === 'archive'
          ? `${pathPrefix} "${filePath}" must be a regular file (symlinks/dirs forbidden).`
          : `${pathPrefix} "${filePath}" must be a regular file.`,
      canonicalBasename: null,
      casingWarning: null,
    };
  }

  const preSize = Number(bigStat.size);
  if (!Number.isSafeInteger(preSize) || preSize <= 0) {
    return {
      ok: false,
      error:
        fileKind === 'archive'
          ? `${labelPrefix} "${filePath}" is empty.`
          : `${labelPrefix} "${filePath}" size ${bigStat.size.toString()} B is outside allowed bounds (1..${maxBytes} B).`,
      canonicalBasename: null,
      casingWarning: null,
    };
  }
  if (preSize > maxBytes) {
    return {
      ok: false,
      error:
        fileKind === 'archive'
          ? `${labelPrefix} "${filePath}" (${bigStat.size.toString()} B) exceeds safety size cap (${maxBytes} B).`
          : `${labelPrefix} "${filePath}" size ${bigStat.size.toString()} B is outside allowed bounds (1..${maxBytes} B).`,
      canonicalBasename: null,
      casingWarning: null,
    };
  }

  let canonicalPath: string;
  try {
    canonicalPath = resolveStrictRealpath(filePath);
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      error: `Failed to read ${fileKind === 'archive' ? 'archive' : 'checksum file'} "${filePath}": ${msg}`,
      canonicalBasename: null,
      casingWarning: null,
    };
  }

  const callerBasename = path.basename(filePath);
  const canonicalBasename = path.basename(canonicalPath);
  const casingWarning =
    canonicalBasename !== callerBasename
      ? `${fileKind === 'archive' ? 'Archive' : 'Checksum'} filename casing mismatch: requested "${callerBasename}", on-disk is "${canonicalBasename}".`
      : null;

  let fd: number | null = null;
  try {
    fd = fs.openSync(canonicalPath, OPEN_READONLY_NOFOLLOW);
    const fdStat = fs.fstatSync(fd, { bigint: true });
    if (!fdStat.isFile()) {
      return {
        ok: false,
        error: `${labelPrefix} "${filePath}" is no longer a regular file.`,
        canonicalBasename,
        casingWarning,
      };
    }
    if (
      bigStat.ino !== 0n &&
      fdStat.ino !== 0n &&
      (fdStat.dev !== bigStat.dev || fdStat.ino !== bigStat.ino)
    ) {
      return {
        ok: false,
        error: `${labelPrefix} "${filePath}" was replaced on disk between inspection and open.`,
        canonicalBasename,
        casingWarning,
      };
    }
    const fdSize = Number(fdStat.size);
    if (!Number.isSafeInteger(fdSize) || fdSize <= 0 || fdSize > maxBytes) {
      return {
        ok: false,
        error:
          fileKind === 'archive'
            ? `${labelPrefix} "${filePath}" (${fdStat.size.toString()} B) exceeds safety size cap (${maxBytes} B) or is outside allowed bounds (1..${maxBytes} B).`
            : `${labelPrefix} "${filePath}" size ${fdStat.size.toString()} B is outside allowed bounds (1..${maxBytes} B).`,
        canonicalBasename,
        casingWarning,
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
        error: `${labelPrefix} "${filePath}" grew past safety size cap (${maxBytes} B) during read.`,
        canonicalBasename,
        casingWarning,
      };
    }
    if (totalRead !== fdSize) {
      return {
        ok: false,
        error: `${labelPrefix} "${filePath}" size changed during read (expected ${fdSize} B, read ${totalRead} B).`,
        canonicalBasename,
        casingWarning,
      };
    }
    return {
      ok: true,
      buffer: readBuf.subarray(0, totalRead),
      canonicalBasename,
      casingWarning,
    };
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      ok: false,
      error: `Failed to read ${fileKind === 'archive' ? 'archive' : 'checksum file'} "${filePath}": ${msg}`,
      canonicalBasename,
      casingWarning,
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

export interface VerifiedReleaseArchiveReadResult {
  readonly report: ReleaseVerifyReport;
  readonly parsedArchive: ParsedDeterministicArchive | null;
  readonly verifiedManifest: VerifiedArchiveManifestInfo | null;
  readonly sha256SidecarSha256?: string | null;
  readonly sha256SidecarBytes?: number | null;
}

export function verifyAndReadReleaseArchive(options: {
  readonly archivePath: string;
  readonly sha256FilePath?: string | null;
  readonly maxUncompressedBytes?: number;
  readonly maxArchiveFileBytes?: number;
}): VerifiedReleaseArchiveReadResult {
  const start = performance.now();
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    const label = formatUntrustedValue(rawOptions);
    return {
      report: {
        ok: false,
        mode: 'verify',
        archivePath: label,
        sha256FilePath: '',
        archiveBytes: 0,
        archiveSha256: '',
        packageName: null,
        packageVersion: null,
        fileCount: 0,
        aggregateSha256: null,
        budgetsOk: false,
        durationMs: roundMs(performance.now() - start),
        errors: [`Invalid verify options "${label}" (expected plain object).`],
      },
      parsedArchive: null,
      verifiedManifest: null,
    };
  }
  const errors: string[] = [];

  let rawArchivePath: unknown;
  let rawSha256FilePath: unknown;
  let rawMaxUncompressedBytes: unknown;
  let rawMaxArchiveFileBytes: unknown;
  try {
    rawArchivePath = options.archivePath;
    rawSha256FilePath = options.sha256FilePath;
    const optMaxUncompressed: unknown = options.maxUncompressedBytes;
    rawMaxUncompressedBytes =
      optMaxUncompressed !== undefined ? optMaxUncompressed : DEFAULT_MAX_UNCOMPRESSED_BYTES;
    rawMaxArchiveFileBytes = options.maxArchiveFileBytes;
  } catch (err: unknown) {
    const msg = formatSafeUnknownError(err);
    return {
      report: {
        ok: false,
        mode: 'verify',
        archivePath: '[Object]',
        sha256FilePath: '',
        archiveBytes: 0,
        archiveSha256: '',
        packageName: null,
        packageVersion: null,
        fileCount: 0,
        aggregateSha256: null,
        budgetsOk: false,
        durationMs: roundMs(performance.now() - start),
        errors: [`Invalid verify options: failed reading option property (${msg}).`],
      },
      parsedArchive: null,
      verifiedManifest: null,
    };
  }

  let archivePath: string;
  let archivePathValid = false;
  if (
    typeof rawArchivePath !== 'string' ||
    rawArchivePath.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawArchivePath)
  ) {
    archivePath = formatUntrustedValue(rawArchivePath);
    errors.push(
      `Invalid archivePath "${archivePath}" (expected non-empty file path without NUL or ASCII control characters).`,
    );
  } else {
    const rawWinErr = validateWindowsPathSegments(rawArchivePath, rawArchivePath, 'archivePath');
    if (rawWinErr !== null) {
      archivePath = rawArchivePath;
      errors.push(rawWinErr);
    } else {
      const resolvedArchive = path.resolve(rawArchivePath);
      const resolvedWinErr = validateWindowsPathSegments(
        resolvedArchive,
        rawArchivePath,
        'archivePath',
      );
      archivePath = resolvedArchive;
      if (resolvedWinErr !== null) {
        errors.push(resolvedWinErr);
      } else {
        archivePathValid = true;
      }
    }
  }

  let sha256FilePath: string;
  if (rawSha256FilePath !== undefined && rawSha256FilePath !== null) {
    if (
      typeof rawSha256FilePath !== 'string' ||
      rawSha256FilePath.trim().length === 0 ||
      CONTROL_CHARS_RE.test(rawSha256FilePath)
    ) {
      sha256FilePath = formatUntrustedValue(rawSha256FilePath);
      errors.push(
        `Invalid sha256FilePath "${sha256FilePath}" (expected non-empty file path without NUL or ASCII control characters).`,
      );
    } else {
      const rawShaWinErr = validateWindowsPathSegments(
        rawSha256FilePath,
        rawSha256FilePath,
        'sha256FilePath',
      );
      if (rawShaWinErr !== null) {
        sha256FilePath = rawSha256FilePath;
        errors.push(rawShaWinErr);
      } else {
        const resolvedSha = path.resolve(rawSha256FilePath);
        const resolvedShaWinErr = validateWindowsPathSegments(
          resolvedSha,
          rawSha256FilePath,
          'sha256FilePath',
        );
        sha256FilePath = resolvedSha;
        if (resolvedShaWinErr !== null) {
          errors.push(resolvedShaWinErr);
        }
      }
    }
  } else {
    sha256FilePath = archivePathValid ? `${archivePath}.sha256` : '';
  }

  let maxUncompressedBytes = DEFAULT_MAX_UNCOMPRESSED_BYTES;
  if (
    typeof rawMaxUncompressedBytes !== 'number' ||
    !Number.isSafeInteger(rawMaxUncompressedBytes) ||
    rawMaxUncompressedBytes <= 0
  ) {
    errors.push(
      `Invalid maxUncompressedBytes "${formatUntrustedValue(rawMaxUncompressedBytes)}" (expected positive safe integer).`,
    );
  } else {
    maxUncompressedBytes = rawMaxUncompressedBytes;
  }

  let maxArchiveFileBytes: number | undefined;
  if (rawMaxArchiveFileBytes !== undefined) {
    if (
      typeof rawMaxArchiveFileBytes !== 'number' ||
      !Number.isSafeInteger(rawMaxArchiveFileBytes) ||
      rawMaxArchiveFileBytes <= 0
    ) {
      errors.push(
        `Invalid maxArchiveFileBytes "${formatUntrustedValue(rawMaxArchiveFileBytes)}" (expected positive safe integer).`,
      );
    } else {
      maxArchiveFileBytes = rawMaxArchiveFileBytes;
    }
  }
  const maxArchiveReadBytes =
    maxArchiveFileBytes !== undefined
      ? Math.min(maxUncompressedBytes, maxArchiveFileBytes)
      : maxUncompressedBytes;

  // Gate BOTH archive and .sha256 disk I/O on upfront config/path validation
  // while still allowing valid-config runs to report both archive and checksum errors together.
  const upfrontConfigValid = errors.length === 0;

  let archiveBytes = 0;
  let archiveSha256 = '';
  let packageName: string | null = null;
  let packageVersion: string | null = null;
  let fileCount = 0;
  let aggregateSha256: string | null = null;
  let budgetsOk = false;
  let parsedArchive: ParsedDeterministicArchive | null = null;
  let verifiedManifest: VerifiedArchiveManifestInfo | null = null;
  let verifiedUncompressedTarBytes: number | null = null;
  let sha256SidecarSha256: string | null = null;
  let sha256SidecarBytes: number | null = null;

  let archiveBuf: Buffer | null = null;
  let canonicalArchiveBasename: string | null = null;
  let archiveAncestorCheck: ReturnType<typeof findForbiddenSymlinkAncestor> | null = null;
  if (upfrontConfigValid) {
    archiveAncestorCheck = findForbiddenSymlinkAncestor(archivePath);
    if (archiveAncestorCheck.kind === 'symlink') {
      errors.push(
        `Archive path "${archivePath}" traverses forbidden symlink ancestor "${archiveAncestorCheck.ancestor}".`,
      );
    } else if (archiveAncestorCheck.kind === 'error') {
      errors.push(
        `Failed to inspect archive ancestor "${archiveAncestorCheck.ancestor}": ${archiveAncestorCheck.message}`,
      );
    } else {
      const readRes = readRegularFileSafeBounded({
        filePath: archivePath,
        maxBytes: maxArchiveReadBytes,
        fileKind: 'archive',
      });
      if (readRes.canonicalBasename !== null) {
        canonicalArchiveBasename = readRes.canonicalBasename;
      }
      if (readRes.casingWarning !== null) {
        errors.push(readRes.casingWarning);
      }
      if (!readRes.ok) {
        errors.push(readRes.error);
      } else {
        archiveBuf = readRes.buffer;
        archiveBytes = archiveBuf.byteLength;
        archiveSha256 = sha256Hex(archiveBuf);
      }
    }
  }

  if (upfrontConfigValid) {
    const shaAncestorCheck =
      archiveAncestorCheck !== null &&
      pathsEqual(path.dirname(sha256FilePath), path.dirname(archivePath))
        ? archiveAncestorCheck
        : findForbiddenSymlinkAncestor(sha256FilePath);
    if (shaAncestorCheck.kind === 'symlink') {
      errors.push(
        `Checksum file "${sha256FilePath}" traverses forbidden symlink ancestor "${shaAncestorCheck.ancestor}".`,
      );
    } else if (shaAncestorCheck.kind === 'error') {
      errors.push(
        `Failed to inspect checksum file ancestor "${shaAncestorCheck.ancestor}": ${shaAncestorCheck.message}`,
      );
    } else {
      const shaReadRes = readRegularFileSafeBounded({
        filePath: sha256FilePath,
        maxBytes: MAX_SHA256_FILE_BYTES,
        fileKind: 'checksum',
      });
      if (shaReadRes.casingWarning !== null) {
        errors.push(shaReadRes.casingWarning);
      }
      if (!shaReadRes.ok) {
        errors.push(shaReadRes.error);
      } else {
        sha256SidecarSha256 = sha256Hex(shaReadRes.buffer);
        sha256SidecarBytes = shaReadRes.buffer.byteLength;
        let shaRaw: string | null = null;
        try {
          shaRaw = decodeStrictUtf8(shaReadRes.buffer, `Checksum file "${sha256FilePath}"`);
        } catch (decodeErr: unknown) {
          const msg =
            decodeErr instanceof Error ? decodeErr.message : formatUntrustedValue(decodeErr);
          errors.push(msg);
        }
        if (shaRaw !== null) {
          const parsedSha = parseSha256FileContent(shaRaw);
          if (parsedSha === null) {
            errors.push(
              `Checksum file "${sha256FilePath}" has invalid format (expected "<64-hex>  <filename>").`,
            );
          } else {
            const expectedBasename = canonicalArchiveBasename ?? path.basename(archivePath);
            if (parsedSha.filename !== expectedBasename) {
              errors.push(
                `Checksum filename mismatch: file declares "${parsedSha.filename}", expected "${expectedBasename}".`,
              );
            }
            if (archiveSha256.length > 0 && parsedSha.sha256 !== archiveSha256) {
              errors.push(
                `Archive SHA-256 mismatch: checksum file=${parsedSha.sha256}, actual=${archiveSha256}.`,
              );
            }
          }
        }
      }
    }
  }

  if (archiveBuf !== null) {
    try {
      const parsedWithSize = parseAndValidateDeterministicTarGzInternal(
        archiveBuf,
        maxUncompressedBytes,
      );
      const parsed = parsedWithSize.parsed;
      parsedArchive = parsed;
      verifiedUncompressedTarBytes = parsedWithSize.uncompressedTarBytes;
      fileCount = parsed.files.length;

      const byPath = new Map<string, ParsedTarFileEntry>();
      for (const f of parsed.files) {
        byPath.set(f.path, f);
      }

      for (const reqFile of [
        'index.html',
        '.vite/manifest.json',
        '.vite/license.md',
        BUILD_MANIFEST_FILENAME,
      ]) {
        if (!byPath.has(reqFile)) {
          errors.push(`Archive is missing required release file "${reqFile}".`);
        }
      }

      const licenseEntry = byPath.get('.vite/license.md');
      if (licenseEntry !== undefined) {
        let licenseText: string | null = null;
        try {
          licenseText = decodeStrictUtf8(licenseEntry.content, 'Archived .vite/license.md');
        } catch (err: unknown) {
          const msg = formatSafeUnknownError(err);
          errors.push(msg);
        }
        if (licenseText !== null && !/phaser/i.test(licenseText)) {
          errors.push('Archived .vite/license.md does not contain Phaser attribution.');
        }
      }

      const archivedEntrySets = verifyArchivedReleaseIntegrity(byPath, errors);

      const manifestEntry = byPath.get(BUILD_MANIFEST_FILENAME);
      if (
        manifestEntry !== undefined &&
        !archivedEntrySets.invalidUtf8Paths.has(BUILD_MANIFEST_FILENAME)
      ) {
        const manifest = parseBuildManifestJson(
          decodeStrictUtf8(manifestEntry.content, `Archived ${BUILD_MANIFEST_FILENAME}`),
          `archived ${BUILD_MANIFEST_FILENAME}`,
        );
        verifiedManifest = {
          manifest,
          manifestRawBytes: manifestEntry.rawBytes,
        };
        packageName = manifest.packageName;
        packageVersion = manifest.packageVersion;
        aggregateSha256 = manifest.aggregateSha256;

        const actualFileMap = buildActualFileMap(parsed.files);
        const beforeManifestErrs = errors.length;
        verifyFilesAgainstBuildManifest(manifest, actualFileMap, errors);
        verifyManifestEntryParity(
          manifest,
          actualFileMap,
          archivedEntrySets.expectedEntryScripts,
          archivedEntrySets.expectedEntryCss,
          errors,
        );
        const manifestIntegrityOk = errors.length === beforeManifestErrs;
        const budgetEval = evaluateBuildBudgets(buildRecomputedBudgetManifest(manifest, actualFileMap));
        budgetsOk = manifestIntegrityOk && budgetEval.ok;
        if (!budgetEval.ok) {
          for (const v of budgetEval.violations) {
            errors.push(v.message);
          }
        }
      }
    } catch (err: unknown) {
      const msg = formatSafeUnknownError(err);
      errors.push(msg);
    }
  }

  const report: ReleaseVerifyReport = {
    ok: errors.length === 0,
    mode: 'verify',
    archivePath,
    sha256FilePath,
    archiveBytes,
    archiveSha256,
    packageName,
    packageVersion,
    fileCount,
    aggregateSha256,
    budgetsOk,
    durationMs: roundMs(performance.now() - start),
    errors,
  };

  let boundVerifiedManifest: VerifiedArchiveManifestInfo | null = null;
  if (
    report.ok &&
    verifiedManifest !== null &&
    verifiedUncompressedTarBytes !== null &&
    SHA256_HEX_RE.test(archiveSha256) &&
    packageName !== null &&
    packageVersion !== null &&
    aggregateSha256 !== null
  ) {
    const frozen = freezeVerifiedArchiveManifest(verifiedManifest);
    const binding: VerifiedArchiveBindingView = Object.freeze({
      archiveSha256,
      archiveBytes,
      fileCount,
      aggregateSha256,
      packageName,
      packageVersion,
      uncompressedTarBytes: verifiedUncompressedTarBytes,
      frozenManifest: frozen,
    });
    VERIFIED_ARCHIVE_MANIFEST_BINDINGS.set(frozen, binding);
    VERIFIED_ARCHIVE_REPORT_BINDINGS.set(report, binding);
    boundVerifiedManifest = frozen;
  }

  return {
    report,
    parsedArchive: report.ok ? parsedArchive : null,
    verifiedManifest: boundVerifiedManifest,
    sha256SidecarSha256,
    sha256SidecarBytes,
  };
}

export function verifyReleaseArchive(options: {
  readonly archivePath: string;
  readonly sha256FilePath?: string | null;
  readonly maxUncompressedBytes?: number;
}): ReleaseVerifyReport {
  return verifyAndReadReleaseArchive(options).report;
}

export function formatPackUsage(): string {
  return [
    'Usage:',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/pack.ts [pack-options]',
    '  node --import ./tools/balance/ts-loader.mjs tools/release/pack.ts --verify <archive.tar.gz> [options]',
    '',
    'Pack Options:',
    '  --dist-dir <path>      Built release directory to archive (default: ./dist)',
    '  --out-dir <path>       Output directory for deterministic .tar.gz + .sha256 (default: ./.vite/release)',
    '  --out <file.tar.gz>    Explicit output .tar.gz file path (mutually exclusive with --out-dir)',
    '',
    'Verify Options:',
    '  --verify <file.tar.gz> Verify archive checksum, deterministic tar/gzip headers, manifest & budgets',
    '  --sha256-file <path>   Optional explicit .sha256 file path (default: <archive>.sha256)',
    '',
    'Common Options:',
    '  --json                 Emit machine-readable JSON report to stdout',
    '  -h, --help             Show this help message',
  ].join('\n');
}

const VALUE_TAKING_PACK_FLAGS: ReadonlySet<string> = new Set([
  '--dist-dir',
  '--out-dir',
  '--out',
  '--verify',
  '--sha256-file',
]);

function formatPackFiniteFixed2(value: unknown): string {
  return formatFiniteFixedNoNegZero(value, 2);
}

export function formatPackHumanReport(report: ReleasePackReport | ReleaseVerifyReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release pack report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release pack report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release pack report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const rawMode = safeReadProp(rawReport, 'mode', 'release pack report.mode');
  if (rawMode !== 'pack' && rawMode !== 'verify') {
    throw new Error(
      `Invalid release pack report.mode "${formatUntrustedValue(rawMode)}" (expected "pack" or "verify").`,
    );
  }
  const errorsSnap = safeReadDenseArray(
    safeReadProp(rawReport, 'errors', 'release pack report.errors'),
    'release pack report.errors',
  ).map((item) => formatUntrustedValue(item));

  const durStr = formatPackFiniteFixed2(
    safeReadProp(rawReport, 'durationMs', 'release pack report.durationMs'),
  );
  const archivePathStr = formatUntrustedValue(
    safeReadProp(rawReport, 'archivePath', 'release pack report.archivePath'),
  );
  const archiveBytesStr = formatUntrustedValue(
    safeReadProp(rawReport, 'archiveBytes', 'release pack report.archiveBytes'),
  );
  const fileCountStr = formatUntrustedValue(
    safeReadProp(rawReport, 'fileCount', 'release pack report.fileCount'),
  );
  const shaPathStr = formatUntrustedValue(
    safeReadProp(rawReport, 'sha256FilePath', 'release pack report.sha256FilePath'),
  );
  const rawArchiveSha = safeReadProp(
    rawReport,
    'archiveSha256',
    'release pack report.archiveSha256',
  );
  const archiveShaStr = typeof rawArchiveSha === 'string' ? rawArchiveSha : formatUntrustedValue(rawArchiveSha);
  const rawAggSha = safeReadProp(rawReport, 'aggregateSha256', 'release pack report.aggregateSha256');
  const rawPkgName = safeReadProp(rawReport, 'packageName', 'release pack report.packageName');
  const rawPkgVer = safeReadProp(
    rawReport,
    'packageVersion',
    'release pack report.packageVersion',
  );
  let budgetsOk = false;
  if (rawMode === 'verify') {
    const rawBudgetsOk = safeReadProp(rawReport, 'budgetsOk', 'release pack report.budgetsOk');
    if (typeof rawBudgetsOk !== 'boolean') {
      throw new Error(
        `Invalid release pack report.budgetsOk "${formatUntrustedValue(rawBudgetsOk)}" (expected boolean).`,
      );
    }
    budgetsOk = rawBudgetsOk;
  }

  const lines: string[] = [];
  if (rawMode === 'pack') {
    lines.push(`Nightcodex Release Pack — ${rawOk ? 'PASS' : 'FAIL'} (${durStr} ms)`);
    lines.push(
      `Package    : ${formatUntrustedValue(rawPkgName)}@${formatUntrustedValue(rawPkgVer)}`,
    );
    lines.push(
      `Dist Dir   : ${formatUntrustedValue(safeReadProp(rawReport, 'distDir', 'release pack report.distDir'))}`,
    );
    lines.push(`Archive    : ${archivePathStr} (${archiveBytesStr} B, ${fileCountStr} files)`);
    lines.push(`Checksum   : ${shaPathStr}`);
    lines.push(`ArchiveSHA : ${archiveShaStr}`);
    lines.push(`BuildSHA   : ${formatUntrustedValue(rawAggSha)}`);
  } else {
    lines.push(`Nightcodex Release Archive Verify — ${rawOk ? 'PASS' : 'FAIL'} (${durStr} ms)`);
    lines.push(`Archive    : ${archivePathStr} (${archiveBytesStr} B, ${fileCountStr} files)`);
    lines.push(`Checksum   : ${shaPathStr}`);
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
    if (archiveShaStr.length > 0 && rawArchiveSha !== null && rawArchiveSha !== undefined) {
      lines.push(`ArchiveSHA : ${archiveShaStr}`);
    }
    if (rawAggSha !== null && rawAggSha !== undefined) {
      lines.push(
        `BuildSHA   : ${formatUntrustedValue(rawAggSha)} (budgets=${budgetsOk ? 'PASS' : 'FAIL'})`,
      );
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

function isMainModule(): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined) {
    return false;
  }
  return pathsEqual(safeRealpath(entryArg), safeRealpath(THIS_FILE));
}

function runCli(): void {
  const rawArgs = process.argv.slice(2);
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_PACK_FLAGS);
  try {
    const options = parsePackCliArgs(rawArgs, REPO_ROOT);
    if (options.help) {
      process.stdout.write(`${formatPackUsage()}\n`);
      return;
    }

    const report: ReleasePackReport | ReleaseVerifyReport =
      options.mode === 'verify'
        ? verifyReleaseArchive({
            archivePath: options.verifyArchivePath!,
            sha256FilePath: options.sha256FilePath,
          })
        : packReleaseArchive({
            distDir: options.distDir,
            outDir: options.outDir,
            outFile: options.outFile,
            repoRoot: REPO_ROOT,
          });

    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatPackHumanReport(report)}\n`);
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
