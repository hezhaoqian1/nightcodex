import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import type { Plugin, Rolldown, UserConfig } from 'vite';
import {
  DEFAULT_RELEASE_BUDGETS,
  MAX_SAFE_CLI_ARGV_LENGTH,
  REPO_ROOT as BUILD_REPO_ROOT,
  assertOptionalAbortSignal,
  bytesToDecimalKb,
  classifyArtifactKind,
  compareAscii,
  createMarkdownHostPathRedactor,
  createRetryableSingletonLoader,
  evaluateBuildBudgets,
  extractChunkNameFromPathWithSortedKnown,
  findForbiddenSymlinkAncestor,
  formatFiniteFixedNoNegZero,
  formatUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  readRegularFileSafeBounded,
  safeReadDenseArray,
  safeReadProp,
  snapshotAndValidateReleaseBudgetConfig,
  validateCliArgv,
  validateWindowsPathSegments,
  type ArtifactFileEntry,
  type BuildBudgetEvaluation,
  type BuildManifest,
  type ChunkSizeBudget,
  type ReleaseBudgetConfig,
} from './build';

const THIS_FILE = fileURLToPath(import.meta.url);
export const REPO_ROOT = BUILD_REPO_ROOT;

export const DEFAULT_ANALYZE_TOP = 20;
export const MAX_ANALYZE_TOP = 500;
export const MAX_WHY_QUERY_LENGTH = 200;
const MAX_CHUNK_NAME_LENGTH = 128;
const MAX_DISPLAY_WHY_MATCHES = 20;
const MAX_RECORDED_CYCLES = 100;
const MAX_EXTRA_ROOT_PREFIXES = 256;
const MAX_PACKAGE_JSON_BYTES = 1 * 1024 * 1024; // 1 MiB

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const POSITIVE_INT_RE = /^\d+$/;
const POSITIVE_FINITE_NUMBER_RE = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const SRC_JS_TS_MODULE_RE = /^src\/.+\.[cm]?[jt]sx?$/i;
const MD_CONTROL_AND_BIDI_RE =
  /[\x00-\x1f\x7f\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;

// The 10 domain chunks configured in vite.config.ts#build.rolldownOptions.output.codeSplitting.groups.
export const DOMAIN_CHUNK_NAMES: readonly string[] = [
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
];

const DOMAIN_CHUNK_SET: ReadonlySet<string> = new Set(DOMAIN_CHUNK_NAMES);

// Intentional entry-shell modules kept in the `index` chunk by vite.config.ts
// (src/scenes/index.ts mounts the app & imports src/ui/styles.css into the index entry).
const ALLOWED_INDEX_ENTRY_SRC_MODULES: ReadonlySet<string> = new Set([
  'src/main.ts',
  'src/scenes/index.ts',
]);

const VALUE_TAKING_NON_FORMAT_FLAGS: ReadonlySet<string> = new Set([
  '--chunk',
  '--top',
  '--why',
  '--max-module-kb',
]);

type ViteRuntimeModule = typeof import('vite');
const loadViteModule = createRetryableSingletonLoader<ViteRuntimeModule>(() => import('vite'));

export type AnalyzeOutputFormat = 'human' | 'json' | 'markdown';

export interface AnalyzeCliOptions {
  readonly chunk: string | null;
  readonly top: number;
  readonly why: string | null;
  readonly failOnBudget: boolean;
  readonly failOnUnassigned: boolean;
  readonly maxModuleKb: number | null;
  readonly format: AnalyzeOutputFormat;
  readonly json: boolean;
  readonly help: boolean;
}

export interface AnalyzeReleaseOptions {
  readonly repoRoot?: string;
  readonly chunk?: string | null;
  readonly top?: number;
  readonly why?: string | null;
  readonly failOnBudget?: boolean;
  readonly failOnUnassigned?: boolean;
  readonly maxModuleKb?: number | null;
  readonly budgets?: ReleaseBudgetConfig;
  readonly signal?: AbortSignal;
}

export interface AnalyzeSnapshotOptions {
  readonly chunk?: string | null;
  readonly top?: number;
  readonly why?: string | null;
  readonly failOnBudget?: boolean;
  readonly failOnUnassigned?: boolean;
  readonly maxModuleKb?: number | null;
  readonly budgets?: ReleaseBudgetConfig;
}

export interface RolldownSnapshotModule {
  readonly id: string;
  readonly renderedLength: number;
  readonly code?: string | null;
  readonly originalBytes?: number | null;
}

export interface RolldownSnapshotChunk {
  readonly fileName: string;
  readonly name: string;
  readonly isEntry: boolean;
  readonly isDynamicEntry?: boolean;
  readonly code: string;
  readonly imports: readonly string[];
  readonly dynamicImports: readonly string[];
  readonly modules: readonly RolldownSnapshotModule[];
}

export interface RolldownSnapshotAsset {
  readonly fileName: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
}

export interface RolldownSnapshotModuleInfo {
  readonly id: string;
  readonly isEntry: boolean;
  readonly importers: readonly string[];
  readonly dynamicImporters: readonly string[];
  readonly importedIds?: readonly string[];
  readonly dynamicallyImportedIds?: readonly string[];
  readonly originalBytes?: number | null;
}

export interface AnalyzeSnapshotPackageMetadata {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly base: string;
  readonly phaserVersion: string;
  readonly viteVersion: string;
}

export interface RolldownBundleSnapshot {
  readonly repoRoot?: string;
  readonly extraRootPrefixes?: readonly string[];
  readonly metadata?: Partial<AnalyzeSnapshotPackageMetadata>;
  readonly chunks: readonly RolldownSnapshotChunk[];
  readonly assets?: readonly RolldownSnapshotAsset[];
  readonly moduleInfos?: readonly RolldownSnapshotModuleInfo[];
  readonly buildDurationMs?: number;
}

export interface AnalyzedModuleEntry {
  readonly id: string;
  readonly chunkName: string;
  readonly fileName: string;
  readonly subtree: string;
  readonly renderedBytes: number;
  readonly renderedKb: number;
  readonly originalBytes: number | null;
  readonly estimatedMinifiedBytes: number;
  readonly estimatedMinifiedKb: number;
  readonly estimatedGzipBytes: number;
  readonly estimatedGzipKb: number;
  readonly shareOfChunkPct: number;
  readonly shareOfTotalJsPct: number;
  readonly isUnassignedSrc: boolean;
}

export interface AnalyzedSubtreeEntry {
  readonly subtree: string;
  readonly moduleCount: number;
  readonly chunks: readonly string[];
  readonly renderedBytes: number;
  readonly renderedKb: number;
  readonly estimatedMinifiedBytes: number;
  readonly estimatedMinifiedKb: number;
  readonly estimatedGzipBytes: number;
  readonly estimatedGzipKb: number;
  readonly shareOfScopePct: number;
}

export interface AnalyzedChunkEntry {
  readonly chunkName: string;
  readonly fileName: string;
  readonly isEntry: boolean;
  readonly isDynamicEntry: boolean;
  readonly isDomainChunk: boolean;
  readonly rawBytes: number;
  readonly decimalKb: number;
  readonly gzipBytes: number;
  readonly gzipDecimalKb: number;
  readonly moduleCount: number;
  readonly renderedBytes: number;
  readonly staticImports: readonly string[];
  readonly dynamicImports: readonly string[];
  readonly rawBudgetBytes: number;
  readonly gzipBudgetBytes: number;
  readonly rawHeadroomBytes: number;
  readonly gzipHeadroomBytes: number;
  readonly overBudget: boolean;
  readonly unassignedSrcModules: readonly string[];
}

export interface AnalyzedWhyHop {
  readonly id: string;
  readonly via: 'entry' | 'static' | 'dynamic';
}

export interface AnalyzedWhyMatch {
  readonly id: string;
  readonly chunkName: string;
  readonly fileName: string;
  readonly renderedBytes: number;
  readonly estimatedMinifiedBytes: number;
  readonly estimatedMinifiedKb: number;
  readonly reachableFromEntry: boolean;
  readonly depth: number;
  readonly chain: readonly AnalyzedWhyHop[];
}

export interface UnassignedModuleFinding {
  readonly id: string;
  readonly chunkName: string;
  readonly fileName: string;
  readonly estimatedMinifiedBytes: number;
  readonly estimatedMinifiedKb: number;
}

export interface AnalyzeChunkGraphAudit {
  readonly chunkCount: number;
  readonly staticEdgeCount: number;
  readonly dynamicEdgeCount: number;
  readonly cycles: readonly string[];
  readonly danglingImports: readonly string[];
  readonly unassignedModules: readonly UnassignedModuleFinding[];
}

export interface AnalyzeGateCheck {
  readonly id: 'budget' | 'unassigned-modules' | 'max-module-kb';
  readonly ok: boolean;
  readonly actual: number;
  readonly limit: number;
  readonly unit: 'violations' | 'modules' | 'kB';
  readonly message: string;
}

export interface ReleaseAnalyzeReport {
  readonly ok: boolean;
  readonly schemaVersion: 1;
  readonly repoRoot: string | null;
  readonly metadata: AnalyzeSnapshotPackageMetadata;
  readonly buildDurationMs: number;
  readonly filters: {
    readonly chunk: string | null;
    readonly top: number;
    readonly why: string | null;
    readonly maxModuleKb: number | null;
    readonly failOnBudget: boolean;
    readonly failOnUnassigned: boolean;
  };
  readonly totals: {
    readonly jsChunkCount: number;
    readonly assetCount: number;
    readonly moduleCount: number;
    readonly scopedModuleCount: number;
    readonly jsRawBytes: number;
    readonly jsDecimalKb: number;
    readonly jsGzipBytes: number;
    readonly jsGzipDecimalKb: number;
    readonly cssRawBytes: number;
    readonly cssDecimalKb: number;
    readonly cssGzipBytes: number;
    readonly cssGzipDecimalKb: number;
    readonly totalRawBytes: number;
    readonly totalDecimalKb: number;
    readonly totalGzipBytes: number;
    readonly totalGzipDecimalKb: number;
  };
  readonly chunks: readonly AnalyzedChunkEntry[];
  readonly modules: readonly AnalyzedModuleEntry[];
  readonly subtrees: readonly AnalyzedSubtreeEntry[];
  readonly whyMatches: readonly AnalyzedWhyMatch[];
  readonly chunkGraph: AnalyzeChunkGraphAudit;
  readonly budgets: BuildBudgetEvaluation;
  readonly gates: {
    readonly ok: boolean;
    readonly checks: readonly AnalyzeGateCheck[];
    readonly failures: readonly string[];
  };
}

export interface FormatAnalyzeMarkdownOptions {
  readonly top?: number;
  readonly includePaths?: boolean;
}

function hasOwn(obj: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const scaled = value * 100;
  return Number.isFinite(scaled) ? normalizeZero(Math.round(scaled) / 100) : normalizeZero(value);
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

function readPropSafe(obj: Readonly<Record<string, unknown>>, key: string, label: string): unknown {
  return safeReadProp(obj, key, `${label}.${key}`);
}

function readDenseArraySafe(
  raw: unknown,
  label: string,
  maxLength?: number,
): readonly unknown[] {
  return safeReadDenseArray(raw, label, maxLength);
}

function assertSafeNonNegativeByteCount(value: unknown, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER
  ) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(value)}" (expected finite number in [0, ${Number.MAX_SAFE_INTEGER}]).`,
    );
  }
  return normalizeZero(Math.round(value));
}

function safeAddByteCount(acc: number, delta: number, label: string): number {
  const next = acc + delta;
  if (!Number.isSafeInteger(next) || next < 0) {
    throw new Error(
      `Byte count overflow while accumulating ${label} (exceeds ${Number.MAX_SAFE_INTEGER}).`,
    );
  }
  return normalizeZero(next);
}

function safeBytesToDecimalKb(bytes: number): number {
  return normalizeZero(bytesToDecimalKb(bytes));
}

function assertSafeRepoRootPath(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    CONTROL_CHARS_RE.test(rawRepoRoot)
  ) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  const rawSegErr = validateWindowsPathSegments(rawRepoRoot, rawRepoRoot, 'repoRoot');
  if (rawSegErr !== null) {
    throw new Error(rawSegErr);
  }
  const resolved = path.resolve(rawRepoRoot);
  const resSegErr = validateWindowsPathSegments(resolved, rawRepoRoot, 'repoRoot');
  if (resSegErr !== null) {
    throw new Error(resSegErr);
  }
  if (pathsEqual(path.parse(resolved).root, resolved)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

function assertExistingSafeRepoRootDir(rawRepoRoot: unknown): string {
  const resolved = assertSafeRepoRootPath(rawRepoRoot);
  const ancestor = findForbiddenSymlinkAncestor(resolved);
  if (ancestor.kind === 'symlink') {
    throw new Error(
      `Refusing repoRoot "${resolved}": traverses forbidden symbolic link/junction ancestor "${ancestor.ancestor}".`,
    );
  }
  if (ancestor.kind === 'error') {
    throw new Error(
      `Refusing repoRoot "${resolved}": failed ancestor inspection at "${ancestor.ancestor}": ${ancestor.message}`,
    );
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch (err: unknown) {
    throw new Error(
      `Refusing repoRoot "${resolved}": cannot inspect directory (${formatUnknownError(err)}).`,
    );
  }
  if (stat.isSymbolicLink()) {
    throw new Error(
      `Refusing repoRoot "${resolved}": target is a symbolic link/junction (expected regular non-symlink directory).`,
    );
  }
  if (!stat.isDirectory()) {
    throw new Error(
      `Refusing repoRoot "${resolved}": must be a regular non-symlink directory.`,
    );
  }
  return resolved;
}

function validateChunkFilterValue(raw: unknown, label: string): string {
  if (
    typeof raw !== 'string' ||
    raw.trim().length === 0 ||
    raw !== raw.trim() ||
    /\s/.test(raw) ||
    CONTROL_CHARS_RE.test(raw) ||
    raw.length > MAX_CHUNK_NAME_LENGTH
  ) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(raw)}" (expected non-empty chunk name without whitespace or control characters, <= ${MAX_CHUNK_NAME_LENGTH} chars).`,
    );
  }
  return raw;
}

function validateTopValue(raw: unknown, label: string): number {
  if (
    typeof raw !== 'number' ||
    !Number.isSafeInteger(raw) ||
    raw < 1 ||
    raw > MAX_ANALYZE_TOP
  ) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(raw)}" (expected integer in [1, ${MAX_ANALYZE_TOP}]).`,
    );
  }
  return raw;
}

function validateWhyQueryValue(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || CONTROL_CHARS_RE.test(raw)) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(raw)}" (expected non-empty substring without control characters, <= ${MAX_WHY_QUERY_LENGTH} chars).`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WHY_QUERY_LENGTH) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(raw)}" (expected non-empty substring without control characters, <= ${MAX_WHY_QUERY_LENGTH} chars).`,
    );
  }
  return trimmed;
}

function validateMaxModuleKbValue(raw: unknown, label: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(raw)}" (expected finite positive number > 0).`,
    );
  }
  return normalizeZero(raw);
}

function parseTopCliArg(raw: string): number {
  if (CONTROL_CHARS_RE.test(raw)) {
    throw new Error(`Invalid --top="${formatUntrustedValue(raw)}" (expected integer in [1, ${MAX_ANALYZE_TOP}]).`);
  }
  const trimmed = raw.trim();
  if (!POSITIVE_INT_RE.test(trimmed)) {
    throw new Error(`Invalid --top="${raw}" (expected integer in [1, ${MAX_ANALYZE_TOP}]).`);
  }
  const parsed = Number(trimmed);
  return validateTopValue(parsed, '--top');
}

function parseMaxModuleKbCliArg(raw: string): number {
  if (CONTROL_CHARS_RE.test(raw)) {
    throw new Error(`Invalid --max-module-kb="${formatUntrustedValue(raw)}" (expected finite positive number > 0).`);
  }
  const trimmed = raw.trim();
  if (!POSITIVE_FINITE_NUMBER_RE.test(trimmed)) {
    throw new Error(`Invalid --max-module-kb="${raw}" (expected finite positive number > 0).`);
  }
  const parsed = Number(trimmed);
  return validateMaxModuleKbValue(parsed, '--max-module-kb');
}

function parseFormatCliArg(raw: string): AnalyzeOutputFormat {
  if (raw === 'human' || raw === 'json' || raw === 'markdown') {
    return raw;
  }
  throw new Error(
    `Invalid --format="${formatUntrustedValue(raw)}" (expected "human", "json", or "markdown").`,
  );
}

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
      if (VALUE_TAKING_NON_FORMAT_FLAGS.has(arg)) {
        i += 1;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function parseAnalyzeCliArgs(argv: readonly string[]): AnalyzeCliOptions {
  const validatedArgv = validateCliArgv(argv);

  let chunk: string | null = null;
  let sawChunk = false;
  let top = DEFAULT_ANALYZE_TOP;
  let sawTop = false;
  let why: string | null = null;
  let sawWhy = false;
  let failOnBudget = false;
  let sawFailOnBudget = false;
  let failOnUnassigned = false;
  let sawFailOnUnassigned = false;
  let maxModuleKb: number | null = null;
  let sawMaxModuleKb = false;
  let parsedFormat: AnalyzeOutputFormat | null = null;
  let sawJson = false;
  let help = false;
  let sawHelp = false;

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
    } else if (arg === '--chunk') {
      if (sawChunk) {
        throw new Error('Duplicate --chunk option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined || next.trimStart().startsWith('-')) {
        throw new Error('Option --chunk requires a non-empty chunk name.');
      }
      chunk = validateChunkFilterValue(next, '--chunk');
      sawChunk = true;
      i += 1;
    } else if (arg.startsWith('--chunk=')) {
      if (sawChunk) {
        throw new Error('Duplicate --chunk option.');
      }
      chunk = validateChunkFilterValue(arg.slice('--chunk='.length), '--chunk');
      sawChunk = true;
    } else if (arg === '--top') {
      if (sawTop) {
        throw new Error('Duplicate --top option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined) {
        throw new Error(`Option --top requires an integer in [1, ${MAX_ANALYZE_TOP}].`);
      }
      top = parseTopCliArg(next);
      sawTop = true;
      i += 1;
    } else if (arg.startsWith('--top=')) {
      if (sawTop) {
        throw new Error('Duplicate --top option.');
      }
      top = parseTopCliArg(arg.slice('--top='.length));
      sawTop = true;
    } else if (arg === '--why') {
      if (sawWhy) {
        throw new Error('Duplicate --why option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined || next.trimStart().startsWith('-')) {
        throw new Error('Option --why requires a non-empty module substring query.');
      }
      why = validateWhyQueryValue(next, '--why');
      sawWhy = true;
      i += 1;
    } else if (arg.startsWith('--why=')) {
      if (sawWhy) {
        throw new Error('Duplicate --why option.');
      }
      why = validateWhyQueryValue(arg.slice('--why='.length), '--why');
      sawWhy = true;
    } else if (arg === '--fail-on-budget') {
      if (sawFailOnBudget) {
        throw new Error('Duplicate --fail-on-budget option.');
      }
      failOnBudget = true;
      sawFailOnBudget = true;
    } else if (arg === '--fail-on-unassigned') {
      if (sawFailOnUnassigned) {
        throw new Error('Duplicate --fail-on-unassigned option.');
      }
      failOnUnassigned = true;
      sawFailOnUnassigned = true;
    } else if (arg === '--max-module-kb') {
      if (sawMaxModuleKb) {
        throw new Error('Duplicate --max-module-kb option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined) {
        throw new Error('Option --max-module-kb requires a finite positive number > 0.');
      }
      maxModuleKb = parseMaxModuleKbCliArg(next);
      sawMaxModuleKb = true;
      i += 1;
    } else if (arg.startsWith('--max-module-kb=')) {
      if (sawMaxModuleKb) {
        throw new Error('Duplicate --max-module-kb option.');
      }
      maxModuleKb = parseMaxModuleKbCliArg(arg.slice('--max-module-kb='.length));
      sawMaxModuleKb = true;
    } else if (arg === '--format') {
      if (parsedFormat !== null) {
        throw new Error('Duplicate --format option.');
      }
      const next = validatedArgv[i + 1];
      if (next === undefined) {
        throw new Error('Option --format requires "human", "json", or "markdown".');
      }
      parsedFormat = parseFormatCliArg(next);
      i += 1;
    } else if (arg.startsWith('--format=')) {
      if (parsedFormat !== null) {
        throw new Error('Duplicate --format option.');
      }
      parsedFormat = parseFormatCliArg(arg.slice('--format='.length));
    } else if (arg === '--json') {
      if (sawJson) {
        throw new Error('Duplicate --json option.');
      }
      sawJson = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (parsedFormat !== null && sawJson) {
    throw new Error('Options --format and --json are mutually exclusive.');
  }

  const effectiveFormat: AnalyzeOutputFormat = parsedFormat ?? (sawJson ? 'json' : 'human');

  return {
    chunk,
    top,
    why,
    failOnBudget,
    failOnUnassigned,
    maxModuleKb,
    format: effectiveFormat,
    json: effectiveFormat === 'json',
    help,
  };
}

function stripLeadingDotSlash(value: string): string {
  let out = value.replace(/\\/g, '/');
  while (out.startsWith('./')) {
    out = out.slice(2);
  }
  return out;
}

function stripQuerySuffix(moduleId: string): string {
  const qIdx = moduleId.indexOf('?');
  return qIdx === -1 ? moduleId : moduleId.slice(0, qIdx);
}

function stripPrefixCaseAware(
  candidate: string,
  prefixWithSlash: string,
  caseInsensitive: boolean,
): string | null {
  if (candidate.length <= prefixWithSlash.length) {
    return null;
  }
  if (caseInsensitive) {
    if (candidate.slice(0, prefixWithSlash.length).toLowerCase() === prefixWithSlash.toLowerCase()) {
      return candidate.slice(prefixWithSlash.length);
    }
    return null;
  }
  return candidate.startsWith(prefixWithSlash) ? candidate.slice(prefixWithSlash.length) : null;
}

function buildRepoRootPrefixes(
  repoRoot: string | null,
  extraRootPrefixes: readonly string[] = [],
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushNorm = (raw: string): void => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return;
    }
    let posix = trimmed.replace(/\\/g, '/');
    while (posix.length > 1 && posix.endsWith('/')) {
      posix = posix.slice(0, -1);
    }
    const withSlash = posix.endsWith('/') ? posix : `${posix}/`;
    if (withSlash.length > 1 && !seen.has(withSlash)) {
      seen.add(withSlash);
      out.push(withSlash);
    }
  };
  if (repoRoot !== null) {
    pushNorm(repoRoot);
  }
  for (const extra of extraRootPrefixes) {
    pushNorm(extra);
  }
  out.sort((a, b) => b.length - a.length || compareAscii(a, b));
  return out;
}

function normalizeModuleId(rawId: string, repoRootPrefixes: readonly string[]): string {
  let isVirtual = false;
  let cursor = rawId;
  for (;;) {
    if (cursor.startsWith('\0')) {
      isVirtual = true;
      cursor = cursor.slice(1);
    } else if (cursor.startsWith('virtual:')) {
      isVirtual = true;
      cursor = cursor.slice('virtual:'.length);
    } else {
      break;
    }
  }
  const qIdx = cursor.indexOf('?');
  const rawPath = qIdx === -1 ? cursor : cursor.slice(0, qIdx);
  const querySuffix = qIdx === -1 ? '' : cursor.slice(qIdx);

  let posix = rawPath.replace(/\\/g, '/');
  const caseInsensitive = process.platform === 'win32' || /^[A-Za-z]:\//.test(posix);
  for (const prefix of repoRootPrefixes) {
    const stripped = stripPrefixCaseAware(posix, prefix, caseInsensitive);
    if (stripped !== null) {
      posix = stripped;
      break;
    }
  }

  if (posix.startsWith('/') || /^[A-Za-z]:\//.test(posix)) {
    const nmIdx = posix.toLowerCase().lastIndexOf('/node_modules/');
    if (nmIdx !== -1) {
      posix = posix.slice(nmIdx + 1);
    }
  }

  posix = stripLeadingDotSlash(posix);
  return isVirtual ? `virtual:${posix}${querySuffix}` : `${posix}${querySuffix}`;
}

function classifyLogicalSubtree(normalizedId: string): string {
  const basePath = stripQuerySuffix(normalizedId);
  if (basePath.startsWith('virtual:')) {
    const rest = basePath.slice('virtual:'.length);
    const slashIdx = rest.indexOf('/');
    return slashIdx > 0 ? `virtual/${rest.slice(0, slashIdx)}` : 'virtual';
  }
  if (basePath.startsWith('node_modules/')) {
    const rest = basePath.slice('node_modules/'.length);
    const parts = rest.split('/').filter((s) => s.length > 0);
    if (parts.length >= 2 && parts[0]!.startsWith('@')) {
      return `node_modules/${parts[0]!}/${parts[1]!}`;
    }
    if (parts.length >= 1) {
      return `node_modules/${parts[0]!}`;
    }
    return 'node_modules';
  }
  const segments = basePath.split('/').filter((s) => s.length > 0);
  if (segments.length <= 1) {
    return '<root>';
  }
  const dirSegments = segments.slice(0, -1);
  if (dirSegments[0] === 'src') {
    const depth = Math.min(3, dirSegments.length);
    return dirSegments.slice(0, depth).join('/');
  }
  const depth = Math.min(2, dirSegments.length);
  return dirSegments.slice(0, depth).join('/');
}

function isSrcJsTsModule(normalizedId: string): boolean {
  return SRC_JS_TS_MODULE_RE.test(stripQuerySuffix(normalizedId));
}

function isUnassignedSrcModule(normalizedId: string, chunkName: string): boolean {
  if (!isSrcJsTsModule(normalizedId)) {
    return false;
  }
  if (DOMAIN_CHUNK_SET.has(chunkName)) {
    return false;
  }
  if (chunkName === 'index' && ALLOWED_INDEX_ENTRY_SRC_MODULES.has(stripQuerySuffix(normalizedId))) {
    return false;
  }
  return true;
}

function snapshotDenseStringArrayStrict(
  raw: unknown,
  label: string,
  maxLength?: number,
): readonly string[] {
  const entries = readDenseArraySafe(raw, label, maxLength);
  const out: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const item: unknown = entries[i];
    if (typeof item !== 'string') {
      throw new Error(`Invalid ${label}[${i}] "${formatUntrustedValue(item)}" (expected string).`);
    }
    out.push(item);
  }
  return out;
}

interface ValidatedSnapshotModule {
  readonly id: string;
  readonly renderedBytes: number;
  readonly originalBytes: number | null;
}

interface ValidatedSnapshotChunk {
  readonly fileName: string;
  readonly name: string;
  readonly isEntry: boolean;
  readonly isDynamicEntry: boolean;
  readonly code: string;
  readonly imports: readonly string[];
  readonly dynamicImports: readonly string[];
  readonly modules: readonly ValidatedSnapshotModule[];
}

interface ValidatedSnapshotAsset {
  readonly fileName: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
}

interface ValidatedSnapshotModuleInfo {
  readonly id: string;
  readonly isEntry: boolean;
  readonly importers: readonly string[];
  readonly dynamicImporters: readonly string[];
  readonly importedIds: readonly string[];
  readonly dynamicallyImportedIds: readonly string[];
  readonly originalBytes: number | null;
}

interface ValidatedBundleSnapshot {
  readonly repoRoot: string | null;
  readonly extraRootPrefixes: readonly string[];
  readonly metadata: AnalyzeSnapshotPackageMetadata;
  readonly buildDurationMs: number;
  readonly chunks: readonly ValidatedSnapshotChunk[];
  readonly assets: readonly ValidatedSnapshotAsset[];
  readonly moduleInfos: readonly ValidatedSnapshotModuleInfo[];
}

function snapshotAndValidateBundleSnapshot(rawSnapshot: unknown): ValidatedBundleSnapshot {
  if (!isPlainObject(rawSnapshot)) {
    throw new Error(
      `Invalid Rolldown bundle snapshot "${formatUntrustedValue(rawSnapshot)}" (expected plain object).`,
    );
  }

  const rawRepoRoot = readPropSafe(rawSnapshot, 'repoRoot', 'snapshot');
  let repoRoot: string | null = null;
  if (rawRepoRoot !== undefined) {
    if (typeof rawRepoRoot !== 'string' || rawRepoRoot.trim().length === 0 || CONTROL_CHARS_RE.test(rawRepoRoot)) {
      throw new Error(
        `Invalid snapshot.repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty string without control characters).`,
      );
    }
    repoRoot = rawRepoRoot;
  }

  const rawExtraRootPrefixes = readPropSafe(rawSnapshot, 'extraRootPrefixes', 'snapshot');
  const extraRootPrefixes: readonly string[] =
    rawExtraRootPrefixes !== undefined
      ? snapshotDenseStringArrayStrict(
          rawExtraRootPrefixes,
          'snapshot.extraRootPrefixes',
          MAX_EXTRA_ROOT_PREFIXES,
        )
      : [];

  const rawBuildDurationMs = readPropSafe(rawSnapshot, 'buildDurationMs', 'snapshot');
  let buildDurationMs = 0;
  if (rawBuildDurationMs !== undefined) {
    if (typeof rawBuildDurationMs !== 'number' || !Number.isFinite(rawBuildDurationMs) || rawBuildDurationMs < 0) {
      throw new Error(
        `Invalid snapshot.buildDurationMs "${formatUntrustedValue(rawBuildDurationMs)}" (expected finite number >= 0).`,
      );
    }
    buildDurationMs = round2(rawBuildDurationMs);
  }

  const rawMetadata = readPropSafe(rawSnapshot, 'metadata', 'snapshot');
  let packageName = 'nightcodex';
  let packageVersion = '0.0.0';
  let base = './';
  let phaserVersion = 'unknown';
  let viteVersion = 'unknown';
  if (rawMetadata !== undefined) {
    if (!isPlainObject(rawMetadata)) {
      throw new Error(
        `Invalid snapshot.metadata "${formatUntrustedValue(rawMetadata)}" (expected plain object).`,
      );
    }
    const readMetaStr = (key: string, fallback: string): string => {
      const val = readPropSafe(rawMetadata, key, 'snapshot.metadata');
      if (val === undefined) {
        return fallback;
      }
      if (typeof val !== 'string' || val.trim().length === 0) {
        throw new Error(
          `Invalid snapshot.metadata.${key} "${formatUntrustedValue(val)}" (expected non-empty string).`,
        );
      }
      return val.trim();
    };
    packageName = readMetaStr('packageName', packageName);
    packageVersion = readMetaStr('packageVersion', packageVersion);
    base = readMetaStr('base', base);
    phaserVersion = readMetaStr('phaserVersion', phaserVersion);
    viteVersion = readMetaStr('viteVersion', viteVersion);
  }

  const rawChunks = readPropSafe(rawSnapshot, 'chunks', 'snapshot');
  const chunkEntries = readDenseArraySafe(rawChunks, 'snapshot.chunks');
  const chunks: ValidatedSnapshotChunk[] = [];
  const seenChunkFileNames = new Set<string>();
  for (let i = 0; i < chunkEntries.length; i += 1) {
    const rawChunk: unknown = chunkEntries[i];
    if (!isPlainObject(rawChunk)) {
      throw new Error(
        `Invalid snapshot.chunks[${i}] "${formatUntrustedValue(rawChunk)}" (expected plain object).`,
      );
    }
    const fileName = readPropSafe(rawChunk, 'fileName', `snapshot.chunks[${i}]`);
    const name = readPropSafe(rawChunk, 'name', `snapshot.chunks[${i}]`);
    const isEntry = readPropSafe(rawChunk, 'isEntry', `snapshot.chunks[${i}]`);
    const isDynamicEntry = readPropSafe(rawChunk, 'isDynamicEntry', `snapshot.chunks[${i}]`);
    const code = readPropSafe(rawChunk, 'code', `snapshot.chunks[${i}]`);
    const importsRaw = readPropSafe(rawChunk, 'imports', `snapshot.chunks[${i}]`);
    const dynamicImportsRaw = readPropSafe(rawChunk, 'dynamicImports', `snapshot.chunks[${i}]`);
    const modulesRaw = readPropSafe(rawChunk, 'modules', `snapshot.chunks[${i}]`);

    if (typeof fileName !== 'string' || CONTROL_CHARS_RE.test(fileName)) {
      throw new Error(
        `Invalid snapshot.chunks[${i}].fileName "${formatUntrustedValue(fileName)}" (expected non-empty string without control characters).`,
      );
    }
    const normChunkFileName = stripLeadingDotSlash(fileName.trim()).trim();
    if (normChunkFileName.length === 0) {
      throw new Error(
        `Invalid snapshot.chunks[${i}].fileName "${formatUntrustedValue(fileName)}" (expected non-empty normalized path).`,
      );
    }
    if (seenChunkFileNames.has(normChunkFileName)) {
      throw new Error(
        `Duplicate snapshot.chunks[${i}].fileName "${normChunkFileName}" (each chunk fileName must be unique after normalization).`,
      );
    }
    seenChunkFileNames.add(normChunkFileName);
    if (typeof name !== 'string') {
      throw new Error(
        `Invalid snapshot.chunks[${i}].name "${formatUntrustedValue(name)}" (expected string).`,
      );
    }
    if (typeof isEntry !== 'boolean') {
      throw new Error(
        `Invalid snapshot.chunks[${i}].isEntry "${formatUntrustedValue(isEntry)}" (expected boolean).`,
      );
    }
    if (isDynamicEntry !== undefined && typeof isDynamicEntry !== 'boolean') {
      throw new Error(
        `Invalid snapshot.chunks[${i}].isDynamicEntry "${formatUntrustedValue(isDynamicEntry)}" (expected boolean).`,
      );
    }
    if (typeof code !== 'string') {
      throw new Error(
        `Invalid snapshot.chunks[${i}].code "${formatUntrustedValue(code)}" (expected string).`,
      );
    }
    const imports = snapshotDenseStringArrayStrict(importsRaw, `snapshot.chunks[${i}].imports`);
    const dynamicImports = snapshotDenseStringArrayStrict(
      dynamicImportsRaw,
      `snapshot.chunks[${i}].dynamicImports`,
    );
    const moduleEntries = readDenseArraySafe(modulesRaw, `snapshot.chunks[${i}].modules`);
    const modules: ValidatedSnapshotModule[] = [];
    for (let j = 0; j < moduleEntries.length; j += 1) {
      const rawMod: unknown = moduleEntries[j];
      if (!isPlainObject(rawMod)) {
        throw new Error(
          `Invalid snapshot.chunks[${i}].modules[${j}] "${formatUntrustedValue(rawMod)}" (expected plain object).`,
        );
      }
      const modId = readPropSafe(rawMod, 'id', `snapshot.chunks[${i}].modules[${j}]`);
      const renderedLength = readPropSafe(
        rawMod,
        'renderedLength',
        `snapshot.chunks[${i}].modules[${j}]`,
      );
      const modCode = readPropSafe(rawMod, 'code', `snapshot.chunks[${i}].modules[${j}]`);
      const originalBytes = readPropSafe(
        rawMod,
        'originalBytes',
        `snapshot.chunks[${i}].modules[${j}]`,
      );

      if (typeof modId !== 'string' || modId.length === 0) {
        throw new Error(
          `Invalid snapshot.chunks[${i}].modules[${j}].id "${formatUntrustedValue(modId)}" (expected non-empty string).`,
        );
      }
      const safeRenderedLength = assertSafeNonNegativeByteCount(
        renderedLength,
        `snapshot.chunks[${i}].modules[${j}].renderedLength`,
      );
      if (modCode !== undefined && modCode !== null && typeof modCode !== 'string') {
        throw new Error(
          `Invalid snapshot.chunks[${i}].modules[${j}].code "${formatUntrustedValue(modCode)}" (expected string or null).`,
        );
      }
      const safeOriginalBytes =
        originalBytes !== undefined && originalBytes !== null
          ? assertSafeNonNegativeByteCount(
              originalBytes,
              `snapshot.chunks[${i}].modules[${j}].originalBytes`,
            )
          : null;

      const renderedBytes =
        typeof modCode === 'string' && modCode.length > 0
          ? normalizeZero(Buffer.byteLength(modCode, 'utf8'))
          : safeRenderedLength;
      modules.push({
        id: modId,
        renderedBytes,
        originalBytes: safeOriginalBytes,
      });
    }

    chunks.push({
      fileName: normChunkFileName,
      name,
      isEntry,
      isDynamicEntry: isDynamicEntry === true,
      code,
      imports,
      dynamicImports,
      modules,
    });
  }

  const rawAssets = readPropSafe(rawSnapshot, 'assets', 'snapshot');
  const assets: ValidatedSnapshotAsset[] = [];
  const seenAssetFileNames = new Set<string>();
  if (rawAssets !== undefined) {
    const assetEntries = readDenseArraySafe(rawAssets, 'snapshot.assets');
    for (let i = 0; i < assetEntries.length; i += 1) {
      const rawAsset: unknown = assetEntries[i];
      if (!isPlainObject(rawAsset)) {
        throw new Error(
          `Invalid snapshot.assets[${i}] "${formatUntrustedValue(rawAsset)}" (expected plain object).`,
        );
      }
      const fileName = readPropSafe(rawAsset, 'fileName', `snapshot.assets[${i}]`);
      const rawBytes = readPropSafe(rawAsset, 'rawBytes', `snapshot.assets[${i}]`);
      const gzipBytes = readPropSafe(rawAsset, 'gzipBytes', `snapshot.assets[${i}]`);
      if (typeof fileName !== 'string' || CONTROL_CHARS_RE.test(fileName)) {
        throw new Error(
          `Invalid snapshot.assets[${i}].fileName "${formatUntrustedValue(fileName)}" (expected non-empty string without control characters).`,
        );
      }
      const normAssetFileName = stripLeadingDotSlash(fileName.trim()).trim();
      if (normAssetFileName.length === 0) {
        throw new Error(
          `Invalid snapshot.assets[${i}].fileName "${formatUntrustedValue(fileName)}" (expected non-empty normalized path).`,
        );
      }
      if (seenAssetFileNames.has(normAssetFileName) || seenChunkFileNames.has(normAssetFileName)) {
        throw new Error(
          `Duplicate snapshot.assets[${i}].fileName "${normAssetFileName}" (each asset/chunk fileName must be unique after normalization).`,
        );
      }
      seenAssetFileNames.add(normAssetFileName);
      const safeRawBytes = assertSafeNonNegativeByteCount(rawBytes, `snapshot.assets[${i}].rawBytes`);
      const safeGzipBytes = assertSafeNonNegativeByteCount(
        gzipBytes,
        `snapshot.assets[${i}].gzipBytes`,
      );
      assets.push({
        fileName: normAssetFileName,
        rawBytes: safeRawBytes,
        gzipBytes: safeGzipBytes,
      });
    }
  }

  const rawModuleInfos = readPropSafe(rawSnapshot, 'moduleInfos', 'snapshot');
  const moduleInfos: ValidatedSnapshotModuleInfo[] = [];
  if (rawModuleInfos !== undefined) {
    const infoEntries = readDenseArraySafe(rawModuleInfos, 'snapshot.moduleInfos');
    for (let i = 0; i < infoEntries.length; i += 1) {
      const rawInfo: unknown = infoEntries[i];
      if (!isPlainObject(rawInfo)) {
        throw new Error(
          `Invalid snapshot.moduleInfos[${i}] "${formatUntrustedValue(rawInfo)}" (expected plain object).`,
        );
      }
      const id = readPropSafe(rawInfo, 'id', `snapshot.moduleInfos[${i}]`);
      const isEntry = readPropSafe(rawInfo, 'isEntry', `snapshot.moduleInfos[${i}]`);
      const importersRaw = readPropSafe(rawInfo, 'importers', `snapshot.moduleInfos[${i}]`);
      const dynamicImportersRaw = readPropSafe(
        rawInfo,
        'dynamicImporters',
        `snapshot.moduleInfos[${i}]`,
      );
      const importedIdsRaw = readPropSafe(rawInfo, 'importedIds', `snapshot.moduleInfos[${i}]`);
      const dynamicallyImportedIdsRaw = readPropSafe(
        rawInfo,
        'dynamicallyImportedIds',
        `snapshot.moduleInfos[${i}]`,
      );
      const originalBytes = readPropSafe(rawInfo, 'originalBytes', `snapshot.moduleInfos[${i}]`);

      if (typeof id !== 'string' || id.length === 0) {
        throw new Error(
          `Invalid snapshot.moduleInfos[${i}].id "${formatUntrustedValue(id)}" (expected non-empty string).`,
        );
      }
      if (typeof isEntry !== 'boolean') {
        throw new Error(
          `Invalid snapshot.moduleInfos[${i}].isEntry "${formatUntrustedValue(isEntry)}" (expected boolean).`,
        );
      }
      const safeInfoOriginalBytes =
        originalBytes !== undefined && originalBytes !== null
          ? assertSafeNonNegativeByteCount(
              originalBytes,
              `snapshot.moduleInfos[${i}].originalBytes`,
            )
          : null;
      moduleInfos.push({
        id,
        isEntry,
        importers: snapshotDenseStringArrayStrict(importersRaw, `snapshot.moduleInfos[${i}].importers`),
        dynamicImporters: snapshotDenseStringArrayStrict(
          dynamicImportersRaw,
          `snapshot.moduleInfos[${i}].dynamicImporters`,
        ),
        importedIds:
          importedIdsRaw !== undefined
            ? snapshotDenseStringArrayStrict(importedIdsRaw, `snapshot.moduleInfos[${i}].importedIds`)
            : [],
        dynamicallyImportedIds:
          dynamicallyImportedIdsRaw !== undefined
            ? snapshotDenseStringArrayStrict(
                dynamicallyImportedIdsRaw,
                `snapshot.moduleInfos[${i}].dynamicallyImportedIds`,
              )
            : [],
        originalBytes: safeInfoOriginalBytes,
      });
    }
  }

  return {
    repoRoot,
    extraRootPrefixes,
    metadata: {
      packageName,
      packageVersion,
      base,
      phaserVersion,
      viteVersion,
    },
    buildDurationMs,
    chunks,
    assets,
    moduleInfos,
  };
}

interface ValidatedAnalyzeControlOptions {
  readonly chunk: string | null;
  readonly top: number;
  readonly why: string | null;
  readonly failOnBudget: boolean;
  readonly failOnUnassigned: boolean;
  readonly maxModuleKb: number | null;
  readonly budgets: ReleaseBudgetConfig;
}

function snapshotAndValidateControlOptions(
  rawOptions: unknown,
  label: string,
): ValidatedAnalyzeControlOptions {
  if (rawOptions === undefined) {
    return {
      chunk: null,
      top: DEFAULT_ANALYZE_TOP,
      why: null,
      failOnBudget: false,
      failOnUnassigned: false,
      maxModuleKb: null,
      budgets: DEFAULT_RELEASE_BUDGETS,
    };
  }
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid ${label} "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }

  const rawChunk = readPropSafe(rawOptions, 'chunk', label);
  const rawTop = readPropSafe(rawOptions, 'top', label);
  const rawWhy = readPropSafe(rawOptions, 'why', label);
  const rawFailOnBudget = readPropSafe(rawOptions, 'failOnBudget', label);
  const rawFailOnUnassigned = readPropSafe(rawOptions, 'failOnUnassigned', label);
  const rawMaxModuleKb = readPropSafe(rawOptions, 'maxModuleKb', label);
  const rawBudgets = readPropSafe(rawOptions, 'budgets', label);

  const chunk =
    rawChunk === undefined || rawChunk === null
      ? null
      : validateChunkFilterValue(rawChunk, 'chunk');
  const top = rawTop !== undefined ? validateTopValue(rawTop, 'top') : DEFAULT_ANALYZE_TOP;
  const why =
    rawWhy === undefined || rawWhy === null ? null : validateWhyQueryValue(rawWhy, 'why');

  if (rawFailOnBudget !== undefined && typeof rawFailOnBudget !== 'boolean') {
    throw new Error(
      `Invalid failOnBudget "${formatUntrustedValue(rawFailOnBudget)}" (expected boolean).`,
    );
  }
  if (rawFailOnUnassigned !== undefined && typeof rawFailOnUnassigned !== 'boolean') {
    throw new Error(
      `Invalid failOnUnassigned "${formatUntrustedValue(rawFailOnUnassigned)}" (expected boolean).`,
    );
  }

  const maxModuleKb =
    rawMaxModuleKb === undefined || rawMaxModuleKb === null
      ? null
      : validateMaxModuleKbValue(rawMaxModuleKb, 'maxModuleKb');

  const budgets =
    rawBudgets !== undefined
      ? snapshotAndValidateReleaseBudgetConfig(rawBudgets)
      : DEFAULT_RELEASE_BUDGETS;

  return {
    chunk,
    top,
    why,
    failOnBudget: rawFailOnBudget === true,
    failOnUnassigned: rawFailOnUnassigned === true,
    maxModuleKb,
    budgets,
  };
}

function detectChunkGraphCyclesIterative(
  nodesSorted: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
  displayLabel: (node: string) => string,
): readonly string[] {
  // 0 = unvisited, 1 = active on DFS path, 2 = completed
  const color = new Map<string, 0 | 1 | 2>();
  const pathStack: string[] = [];
  const pathIndex = new Map<string, number>();
  const seenCycles = new Set<string>();
  const cycles: string[] = [];

  for (const startNode of nodesSorted) {
    if ((color.get(startNode) ?? 0) !== 0) {
      continue;
    }
    const frames: Array<{ readonly node: string; readonly edges: readonly string[]; nextIdx: number }> = [
      { node: startNode, edges: adjacency.get(startNode) ?? [], nextIdx: 0 },
    ];
    color.set(startNode, 1);
    pathIndex.set(startNode, pathStack.length);
    pathStack.push(startNode);

    while (frames.length > 0) {
      const topFrame = frames[frames.length - 1]!;
      if (topFrame.nextIdx >= topFrame.edges.length) {
        frames.pop();
        pathStack.pop();
        pathIndex.delete(topFrame.node);
        color.set(topFrame.node, 2);
        continue;
      }
      const target = topFrame.edges[topFrame.nextIdx]!;
      topFrame.nextIdx += 1;
      const targetColor = color.get(target) ?? 0;
      if (targetColor === 1) {
        const startIdx = pathIndex.get(target);
        if (startIdx !== undefined && cycles.length < MAX_RECORDED_CYCLES) {
          const cycleParts: string[] = [];
          for (let k = startIdx; k < pathStack.length; k += 1) {
            cycleParts.push(displayLabel(pathStack[k]!));
          }
          cycleParts.push(displayLabel(target));
          const cycleKey = cycleParts.join(' -> ');
          if (!seenCycles.has(cycleKey)) {
            seenCycles.add(cycleKey);
            cycles.push(cycleKey);
          }
        }
      } else if (targetColor === 0) {
        color.set(target, 1);
        pathIndex.set(target, pathStack.length);
        pathStack.push(target);
        frames.push({ node: target, edges: adjacency.get(target) ?? [], nextIdx: 0 });
      }
    }
  }

  cycles.sort(compareAscii);
  return cycles;
}

function buildWhyMatches(
  query: string,
  candidateModules: readonly AnalyzedModuleEntry[],
  moduleInfos: readonly ValidatedSnapshotModuleInfo[],
  entryChunkModuleIds: ReadonlySet<string>,
  repoRootPrefixes: readonly string[],
): readonly AnalyzedWhyMatch[] {
  const lowerQuery = query.toLowerCase();
  const matchingModules: AnalyzedModuleEntry[] = [];
  for (const mod of candidateModules) {
    if (mod.id.toLowerCase().includes(lowerQuery)) {
      matchingModules.push(mod);
    }
  }
  if (matchingModules.length === 0) {
    return [];
  }

  const forwardEdges = new Map<string, Map<string, 'static' | 'dynamic'>>();
  const reverseEdges = new Map<string, Map<string, 'static' | 'dynamic'>>();
  const entryRoots = new Set<string>();

  const addEdge = (from: string, to: string, kind: 'static' | 'dynamic'): void => {
    if (from === to) {
      return;
    }
    let fMap = forwardEdges.get(from);
    if (fMap === undefined) {
      fMap = new Map<string, 'static' | 'dynamic'>();
      forwardEdges.set(from, fMap);
    }
    if (kind === 'static' || !fMap.has(to)) {
      fMap.set(to, kind);
    }

    let rMap = reverseEdges.get(to);
    if (rMap === undefined) {
      rMap = new Map<string, 'static' | 'dynamic'>();
      reverseEdges.set(to, rMap);
    }
    if (kind === 'static' || !rMap.has(from)) {
      rMap.set(from, kind);
    }
  };

  for (const info of moduleInfos) {
    const normId = normalizeModuleId(info.id, repoRootPrefixes);
    if (info.isEntry || normId === 'index.html') {
      entryRoots.add(normId);
    }
    for (const imp of info.importers) {
      addEdge(normalizeModuleId(imp, repoRootPrefixes), normId, 'static');
    }
    for (const dynImp of info.dynamicImporters) {
      addEdge(normalizeModuleId(dynImp, repoRootPrefixes), normId, 'dynamic');
    }
    for (const dep of info.importedIds) {
      addEdge(normId, normalizeModuleId(dep, repoRootPrefixes), 'static');
    }
    for (const dynDep of info.dynamicallyImportedIds) {
      addEdge(normId, normalizeModuleId(dynDep, repoRootPrefixes), 'dynamic');
    }
  }

  if (entryRoots.size === 0) {
    for (const id of entryChunkModuleIds) {
      const importers = reverseEdges.get(id);
      if (importers === undefined || importers.size === 0) {
        entryRoots.add(id);
      }
    }
  }

  const sortedRoots = Array.from(entryRoots).sort((a, b) => {
    if (a === 'index.html' && b !== 'index.html') {
      return -1;
    }
    if (b === 'index.html' && a !== 'index.html') {
      return 1;
    }
    return compareAscii(a, b);
  });

  // Single iterative BFS from entry roots -> deterministic shortest importer chains.
  const parentMap = new Map<string, { readonly from: string; readonly via: 'static' | 'dynamic' } | null>();
  const queue: string[] = [];
  for (const root of sortedRoots) {
    if (!parentMap.has(root)) {
      parentMap.set(root, null);
      queue.push(root);
    }
  }

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!;
    const outMap = forwardEdges.get(current);
    if (outMap === undefined || outMap.size === 0) {
      continue;
    }
    const nextEntries = Array.from(outMap.entries()).sort((a, b) => {
      if (a[1] !== b[1]) {
        return a[1] === 'static' ? -1 : 1;
      }
      return compareAscii(a[0], b[0]);
    });
    for (const [targetId, kind] of nextEntries) {
      if (!parentMap.has(targetId)) {
        parentMap.set(targetId, { from: current, via: kind });
        queue.push(targetId);
      }
    }
  }

  const reconstructFromForwardBfs = (targetId: string): readonly AnalyzedWhyHop[] => {
    const revHops: AnalyzedWhyHop[] = [];
    let cursor: string | null = targetId;
    while (cursor !== null) {
      const edge = parentMap.get(cursor);
      if (edge === undefined || edge === null) {
        revHops.push({ id: cursor, via: 'entry' });
        break;
      }
      revHops.push({ id: cursor, via: edge.via });
      cursor = edge.from;
    }
    revHops.reverse();
    return revHops;
  };

  let fallbackParentMap: Map<
    string,
    { readonly from: string; readonly via: 'static' | 'dynamic' } | null
  > | null = null;

  const ensureFallbackParentMap = (): ReadonlyMap<
    string,
    { readonly from: string; readonly via: 'static' | 'dynamic' } | null
  > => {
    if (fallbackParentMap !== null) {
      return fallbackParentMap;
    }
    fallbackParentMap = new Map();
    const allNodes = new Set<string>();
    for (const k of forwardEdges.keys()) {
      allNodes.add(k);
    }
    for (const k of reverseEdges.keys()) {
      allNodes.add(k);
    }
    for (const m of matchingModules) {
      allNodes.add(m.id);
    }
    const zeroInDegreeRoots: string[] = [];
    for (const node of allNodes) {
      if (parentMap.has(node)) {
        continue;
      }
      const imps = reverseEdges.get(node);
      if (imps === undefined || imps.size === 0) {
        zeroInDegreeRoots.push(node);
      }
    }
    zeroInDegreeRoots.sort(compareAscii);
    const fbQueue: string[] = [];
    for (const root of zeroInDegreeRoots) {
      fallbackParentMap.set(root, null);
      fbQueue.push(root);
    }
    for (let head = 0; head < fbQueue.length; head += 1) {
      const current = fbQueue[head]!;
      const outMap = forwardEdges.get(current);
      if (outMap === undefined || outMap.size === 0) {
        continue;
      }
      const nextEntries = Array.from(outMap.entries()).sort((a, b) => {
        if (a[1] !== b[1]) {
          return a[1] === 'static' ? -1 : 1;
        }
        return compareAscii(a[0], b[0]);
      });
      for (const [targetId, kind] of nextEntries) {
        if (!parentMap.has(targetId) && !fallbackParentMap.has(targetId)) {
          fallbackParentMap.set(targetId, { from: current, via: kind });
          fbQueue.push(targetId);
        }
      }
    }
    return fallbackParentMap;
  };

  const reconstructFromMap = (
    map: ReadonlyMap<string, { readonly from: string; readonly via: 'static' | 'dynamic' } | null>,
    targetId: string,
  ): readonly AnalyzedWhyHop[] => {
    const revHops: AnalyzedWhyHop[] = [];
    let cursor: string | null = targetId;
    while (cursor !== null) {
      const edge = map.get(cursor);
      if (edge === undefined || edge === null) {
        revHops.push({ id: cursor, via: 'entry' });
        break;
      }
      revHops.push({ id: cursor, via: edge.via });
      cursor = edge.from;
    }
    revHops.reverse();
    return revHops;
  };

  const matches: AnalyzedWhyMatch[] = [];
  for (const mod of matchingModules) {
    const reachableFromEntry = parentMap.has(mod.id);
    let chain: readonly AnalyzedWhyHop[];
    if (reachableFromEntry) {
      chain = reconstructFromForwardBfs(mod.id);
    } else {
      const fbMap = ensureFallbackParentMap();
      chain = fbMap.has(mod.id)
        ? reconstructFromMap(fbMap, mod.id)
        : [{ id: mod.id, via: 'entry' }];
    }
    matches.push({
      id: mod.id,
      chunkName: mod.chunkName,
      fileName: mod.fileName,
      renderedBytes: mod.renderedBytes,
      estimatedMinifiedBytes: mod.estimatedMinifiedBytes,
      estimatedMinifiedKb: mod.estimatedMinifiedKb,
      reachableFromEntry,
      depth: Math.max(0, chain.length - 1),
      chain,
    });
  }

  matches.sort(
    (a, b) =>
      b.estimatedMinifiedBytes - a.estimatedMinifiedBytes ||
      compareAscii(a.id, b.id) ||
      compareAscii(a.chunkName, b.chunkName),
  );
  return matches;
}

export function analyzeRolldownSnapshot(
  snapshot: RolldownBundleSnapshot,
  options?: AnalyzeSnapshotOptions,
): ReleaseAnalyzeReport {
  const validatedSnapshot = snapshotAndValidateBundleSnapshot(snapshot);
  const ctrl = snapshotAndValidateControlOptions(options, 'analyzeRolldownSnapshot options');
  const repoRootPrefixes = buildRepoRootPrefixes(
    validatedSnapshot.repoRoot,
    validatedSnapshot.extraRootPrefixes,
  );

  const knownChunkNamesSet = new Set<string>();
  for (const name of DOMAIN_CHUNK_NAMES) {
    knownChunkNamesSet.add(name);
  }
  for (const name of ctrl.budgets.requiredChunks) {
    knownChunkNamesSet.add(name);
  }
  for (const name of Object.keys(ctrl.budgets.chunkBudgets)) {
    knownChunkNamesSet.add(name);
  }
  const sortedKnownChunks = Array.from(knownChunkNamesSet)
    .filter((n) => n.length > 0)
    .sort((a, b) => b.length - a.length || compareAscii(a, b));

  // Build originalBytes lookup from moduleInfos so modules without direct originalBytes still resolve it.
  const originalBytesById = new Map<string, number>();
  for (const info of validatedSnapshot.moduleInfos) {
    if (info.originalBytes !== null) {
      originalBytesById.set(normalizeModuleId(info.id, repoRootPrefixes), info.originalBytes);
    }
  }

  interface ComputedChunk {
    readonly fileName: string;
    readonly chunkName: string;
    readonly extractedChunkName: string | null;
    readonly isEntry: boolean;
    readonly isDynamicEntry: boolean;
    readonly rawBytes: number;
    readonly gzipBytes: number;
    readonly imports: readonly string[];
    readonly dynamicImports: readonly string[];
    readonly modules: readonly {
      readonly id: string;
      readonly renderedBytes: number;
      readonly originalBytes: number | null;
    }[];
    readonly renderedBytesSum: number;
  }

  const computedChunks: ComputedChunk[] = [];
  const fileNameToChunkName = new Map<string, string>();
  const chunkNameCounts = new Map<string, number>();
  const chunkNameToFirstFileName = new Map<string, string>();
  const logicalChunkRawTotals = new Map<string, number>();
  const logicalChunkGzipTotals = new Map<string, number>();
  let totalJsRawBytes = 0;
  let totalJsGzipBytes = 0;

  for (const chunk of validatedSnapshot.chunks) {
    const extracted = extractChunkNameFromPathWithSortedKnown(chunk.fileName, sortedKnownChunks);
    const chunkName =
      extracted !== null ? extracted : chunk.name.trim().length > 0 ? chunk.name.trim() : chunk.fileName;
    const codeBuf = Buffer.from(chunk.code, 'utf8');
    const rawBytes = codeBuf.byteLength;
    const gzipBytes = zlib.gzipSync(codeBuf, { level: 9 }).byteLength;

    let renderedBytesSum = 0;
    const normModules: Array<{
      readonly id: string;
      readonly renderedBytes: number;
      readonly originalBytes: number | null;
    }> = [];
    for (const mod of chunk.modules) {
      const normId = normalizeModuleId(mod.id, repoRootPrefixes);
      renderedBytesSum = safeAddByteCount(
        renderedBytesSum,
        mod.renderedBytes,
        `chunk "${chunk.fileName}" renderedBytesSum`,
      );
      const orig = mod.originalBytes ?? originalBytesById.get(normId) ?? null;
      normModules.push({ id: normId, renderedBytes: mod.renderedBytes, originalBytes: orig });
    }

    computedChunks.push({
      fileName: chunk.fileName,
      chunkName,
      extractedChunkName: extracted,
      isEntry: chunk.isEntry,
      isDynamicEntry: chunk.isDynamicEntry,
      rawBytes,
      gzipBytes,
      imports: chunk.imports,
      dynamicImports: chunk.dynamicImports,
      modules: normModules,
      renderedBytesSum,
    });
    fileNameToChunkName.set(chunk.fileName, chunkName);
    chunkNameCounts.set(chunkName, (chunkNameCounts.get(chunkName) ?? 0) + 1);
    if (!chunkNameToFirstFileName.has(chunkName)) {
      chunkNameToFirstFileName.set(chunkName, chunk.fileName);
    }
    if (extracted !== null) {
      logicalChunkRawTotals.set(
        extracted,
        safeAddByteCount(
          logicalChunkRawTotals.get(extracted) ?? 0,
          rawBytes,
          `chunk "${extracted}" rawBytes`,
        ),
      );
      logicalChunkGzipTotals.set(
        extracted,
        safeAddByteCount(
          logicalChunkGzipTotals.get(extracted) ?? 0,
          gzipBytes,
          `chunk "${extracted}" gzipBytes`,
        ),
      );
    }
    totalJsRawBytes = safeAddByteCount(totalJsRawBytes, rawBytes, 'totalJsRawBytes');
    totalJsGzipBytes = safeAddByteCount(totalJsGzipBytes, gzipBytes, 'totalJsGzipBytes');
  }

  // Promote any emitted JS assets into computedChunks so totals, report.chunks,
  // scopedJsRawBytes, --chunk filtering, and budget headroom stay 100% reconciled.
  const nonJsAssets: Array<(typeof validatedSnapshot.assets)[number]> = [];
  for (const asset of validatedSnapshot.assets) {
    const kind = classifyArtifactKind(asset.fileName);
    if (kind !== 'js') {
      nonJsAssets.push(asset);
      continue;
    }
    const extracted = extractChunkNameFromPathWithSortedKnown(asset.fileName, sortedKnownChunks);
    const chunkName = extracted ?? asset.fileName;
    computedChunks.push({
      fileName: asset.fileName,
      chunkName,
      extractedChunkName: extracted,
      isEntry: false,
      isDynamicEntry: false,
      rawBytes: asset.rawBytes,
      gzipBytes: asset.gzipBytes,
      imports: [],
      dynamicImports: [],
      modules: [],
      renderedBytesSum: 0,
    });
    fileNameToChunkName.set(asset.fileName, chunkName);
    chunkNameCounts.set(chunkName, (chunkNameCounts.get(chunkName) ?? 0) + 1);
    if (!chunkNameToFirstFileName.has(chunkName)) {
      chunkNameToFirstFileName.set(chunkName, asset.fileName);
    }
    if (extracted !== null) {
      logicalChunkRawTotals.set(
        extracted,
        safeAddByteCount(
          logicalChunkRawTotals.get(extracted) ?? 0,
          asset.rawBytes,
          `chunk "${extracted}" rawBytes`,
        ),
      );
      logicalChunkGzipTotals.set(
        extracted,
        safeAddByteCount(
          logicalChunkGzipTotals.get(extracted) ?? 0,
          asset.gzipBytes,
          `chunk "${extracted}" gzipBytes`,
        ),
      );
    }
    totalJsRawBytes = safeAddByteCount(totalJsRawBytes, asset.rawBytes, 'totalJsRawBytes');
    totalJsGzipBytes = safeAddByteCount(totalJsGzipBytes, asset.gzipBytes, 'totalJsGzipBytes');
  }

  const availableChunkNames = Array.from(chunkNameCounts.keys()).sort(compareAscii);
  if (ctrl.chunk !== null && !chunkNameCounts.has(ctrl.chunk)) {
    const availText =
      availableChunkNames.length > 0 ? availableChunkNames.join(', ') : '(none)';
    throw new Error(
      `Unknown --chunk "${ctrl.chunk}". Available JS chunks: ${availText}.`,
    );
  }

  // Synthesize a BuildManifest and evaluate budgets via single-source evaluateBuildBudgets from ./build.
  const manifestFiles: ArtifactFileEntry[] = [];
  let totalCssRawBytes = 0;
  let totalCssGzipBytes = 0;
  let totalHtmlRawBytes = 0;
  let totalHtmlGzipBytes = 0;
  let totalRawBytes = totalJsRawBytes;
  let totalGzipBytes = totalJsGzipBytes;

  for (const c of computedChunks) {
    manifestFiles.push({
      path: c.fileName,
      kind: 'js',
      rawBytes: c.rawBytes,
      decimalKb: safeBytesToDecimalKb(c.rawBytes),
      gzipBytes: c.gzipBytes,
      gzipDecimalKb: safeBytesToDecimalKb(c.gzipBytes),
      sha256: '0'.repeat(64),
    });
  }
  for (const asset of nonJsAssets) {
    const kind = classifyArtifactKind(asset.fileName);
    manifestFiles.push({
      path: asset.fileName,
      kind,
      rawBytes: asset.rawBytes,
      decimalKb: safeBytesToDecimalKb(asset.rawBytes),
      gzipBytes: asset.gzipBytes,
      gzipDecimalKb: safeBytesToDecimalKb(asset.gzipBytes),
      sha256: '0'.repeat(64),
    });
    totalRawBytes = safeAddByteCount(totalRawBytes, asset.rawBytes, 'totalRawBytes');
    totalGzipBytes = safeAddByteCount(totalGzipBytes, asset.gzipBytes, 'totalGzipBytes');
    if (kind === 'css') {
      totalCssRawBytes = safeAddByteCount(totalCssRawBytes, asset.rawBytes, 'totalCssRawBytes');
      totalCssGzipBytes = safeAddByteCount(totalCssGzipBytes, asset.gzipBytes, 'totalCssGzipBytes');
    } else if (kind === 'html') {
      totalHtmlRawBytes = safeAddByteCount(totalHtmlRawBytes, asset.rawBytes, 'totalHtmlRawBytes');
      totalHtmlGzipBytes = safeAddByteCount(totalHtmlGzipBytes, asset.gzipBytes, 'totalHtmlGzipBytes');
    }
  }
  manifestFiles.sort((a, b) => compareAscii(a.path, b.path));

  const syntheticManifest: BuildManifest = {
    schemaVersion: 1,
    packageName: validatedSnapshot.metadata.packageName,
    packageVersion: validatedSnapshot.metadata.packageVersion,
    base: validatedSnapshot.metadata.base,
    phaserVersion: validatedSnapshot.metadata.phaserVersion,
    viteVersion: validatedSnapshot.metadata.viteVersion,
    entry: {
      html: 'index.html',
      scripts: [],
      stylesheets: [],
    },
    totals: {
      fileCount: manifestFiles.length,
      rawBytes: totalRawBytes,
      decimalKb: safeBytesToDecimalKb(totalRawBytes),
      gzipBytes: totalGzipBytes,
      gzipDecimalKb: safeBytesToDecimalKb(totalGzipBytes),
      jsRawBytes: totalJsRawBytes,
      jsGzipBytes: totalJsGzipBytes,
      cssRawBytes: totalCssRawBytes,
      cssGzipBytes: totalCssGzipBytes,
      htmlRawBytes: totalHtmlRawBytes,
      htmlGzipBytes: totalHtmlGzipBytes,
    },
    files: manifestFiles,
    aggregateSha256: '0'.repeat(64),
  };

  const budgets = evaluateBuildBudgets(syntheticManifest, ctrl.budgets);

  const unknownChunkBudget: ChunkSizeBudget = {
    maxRawBytes: ctrl.budgets.maxUnknownJsChunkRawBytes,
    maxGzipBytes: ctrl.budgets.maxUnknownJsChunkGzipBytes,
  };

  const allModules: AnalyzedModuleEntry[] = [];
  const analyzedChunks: AnalyzedChunkEntry[] = [];
  const unassignedModules: UnassignedModuleFinding[] = [];
  const entryChunkModuleIds = new Set<string>();

  const chunkGraphAdjacency = new Map<string, readonly string[]>();
  const danglingImports: string[] = [];
  const seenDangling = new Set<string>();
  let staticEdgeCount = 0;
  let dynamicEdgeCount = 0;

  const displayChunkNode = (fileName: string): string => {
    const logical = fileNameToChunkName.get(fileName) ?? fileName;
    return (chunkNameCounts.get(logical) ?? 0) > 1 ? `${logical} (${fileName})` : logical;
  };

  for (const c of computedChunks) {
    const chunkUnassigned: string[] = [];
    for (const mod of c.modules) {
      if (c.isEntry) {
        entryChunkModuleIds.add(mod.id);
      }
      const share = c.renderedBytesSum > 0 ? mod.renderedBytes / c.renderedBytesSum : 0;
      const estimatedMinifiedBytes = normalizeZero(Math.round(c.rawBytes * share));
      const estimatedGzipBytes = normalizeZero(Math.round(c.gzipBytes * share));
      const estimatedMinifiedKb = safeBytesToDecimalKb(estimatedMinifiedBytes);
      const estimatedGzipKb = safeBytesToDecimalKb(estimatedGzipBytes);
      const unassigned =
        c.extractedChunkName !== null
          ? isUnassignedSrcModule(mod.id, c.extractedChunkName)
          : isSrcJsTsModule(mod.id);

      if (unassigned) {
        chunkUnassigned.push(mod.id);
        unassignedModules.push({
          id: mod.id,
          chunkName: c.chunkName,
          fileName: c.fileName,
          estimatedMinifiedBytes,
          estimatedMinifiedKb,
        });
      }

      allModules.push({
        id: mod.id,
        chunkName: c.chunkName,
        fileName: c.fileName,
        subtree: classifyLogicalSubtree(mod.id),
        renderedBytes: mod.renderedBytes,
        renderedKb: safeBytesToDecimalKb(mod.renderedBytes),
        originalBytes: mod.originalBytes,
        estimatedMinifiedBytes,
        estimatedMinifiedKb,
        estimatedGzipBytes,
        estimatedGzipKb,
        shareOfChunkPct: round2(share * 100),
        shareOfTotalJsPct: totalJsRawBytes > 0 ? round2((estimatedMinifiedBytes / totalJsRawBytes) * 100) : 0,
        isUnassignedSrc: unassigned,
      });
    }
    chunkUnassigned.sort(compareAscii);

    const resolveChunkTarget = (rawImp: string): { readonly fileKey: string | null; readonly label: string } => {
      const norm = stripLeadingDotSlash(rawImp);
      if (fileNameToChunkName.has(norm)) {
        return { fileKey: norm, label: fileNameToChunkName.get(norm)! };
      }
      const byLogical = chunkNameToFirstFileName.get(norm);
      if (byLogical !== undefined) {
        return { fileKey: byLogical, label: norm };
      }
      return { fileKey: null, label: norm };
    };

    const resolvedStaticLabels = new Set<string>();
    const resolvedDynamicLabels = new Set<string>();
    const graphTargets = new Set<string>();

    for (const rawImp of c.imports) {
      const target = resolveChunkTarget(rawImp);
      resolvedStaticLabels.add(target.label);
      staticEdgeCount += 1;
      if (target.fileKey !== null) {
        graphTargets.add(target.fileKey);
      } else {
        const key = `${displayChunkNode(c.fileName)} -> ${target.label}`;
        if (!seenDangling.has(key)) {
          seenDangling.add(key);
          danglingImports.push(key);
        }
      }
    }
    for (const rawDyn of c.dynamicImports) {
      const target = resolveChunkTarget(rawDyn);
      resolvedDynamicLabels.add(target.label);
      dynamicEdgeCount += 1;
      if (target.fileKey !== null) {
        graphTargets.add(target.fileKey);
      } else {
        const key = `${displayChunkNode(c.fileName)} -> ${target.label}`;
        if (!seenDangling.has(key)) {
          seenDangling.add(key);
          danglingImports.push(key);
        }
      }
    }

    chunkGraphAdjacency.set(c.fileName, Array.from(graphTargets).sort(compareAscii));

    const chunkBudget: ChunkSizeBudget =
      c.extractedChunkName !== null && hasOwn(ctrl.budgets.chunkBudgets, c.extractedChunkName)
        ? ctrl.budgets.chunkBudgets[c.extractedChunkName]!
        : unknownChunkBudget;
    const effectiveRawForBudget =
      c.extractedChunkName !== null
        ? (logicalChunkRawTotals.get(c.extractedChunkName) ?? c.rawBytes)
        : c.rawBytes;
    const effectiveGzipForBudget =
      c.extractedChunkName !== null
        ? (logicalChunkGzipTotals.get(c.extractedChunkName) ?? c.gzipBytes)
        : c.gzipBytes;

    analyzedChunks.push({
      chunkName: c.chunkName,
      fileName: c.fileName,
      isEntry: c.isEntry,
      isDynamicEntry: c.isDynamicEntry,
      isDomainChunk: c.extractedChunkName !== null && DOMAIN_CHUNK_SET.has(c.extractedChunkName),
      rawBytes: c.rawBytes,
      decimalKb: safeBytesToDecimalKb(c.rawBytes),
      gzipBytes: c.gzipBytes,
      gzipDecimalKb: safeBytesToDecimalKb(c.gzipBytes),
      moduleCount: c.modules.length,
      renderedBytes: c.renderedBytesSum,
      staticImports: Array.from(resolvedStaticLabels).sort(compareAscii),
      dynamicImports: Array.from(resolvedDynamicLabels).sort(compareAscii),
      rawBudgetBytes: chunkBudget.maxRawBytes,
      gzipBudgetBytes: chunkBudget.maxGzipBytes,
      rawHeadroomBytes: normalizeZero(chunkBudget.maxRawBytes - effectiveRawForBudget),
      gzipHeadroomBytes: normalizeZero(chunkBudget.maxGzipBytes - effectiveGzipForBudget),
      overBudget:
        effectiveRawForBudget > chunkBudget.maxRawBytes ||
        effectiveGzipForBudget > chunkBudget.maxGzipBytes,
      unassignedSrcModules: chunkUnassigned,
    });
  }

  analyzedChunks.sort(
    (a, b) =>
      b.rawBytes - a.rawBytes ||
      compareAscii(a.chunkName, b.chunkName) ||
      compareAscii(a.fileName, b.fileName),
  );

  allModules.sort(
    (a, b) =>
      b.estimatedMinifiedBytes - a.estimatedMinifiedBytes ||
      b.renderedBytes - a.renderedBytes ||
      compareAscii(a.id, b.id) ||
      compareAscii(a.chunkName, b.chunkName),
  );

  unassignedModules.sort(
    (a, b) =>
      b.estimatedMinifiedBytes - a.estimatedMinifiedBytes ||
      compareAscii(a.id, b.id) ||
      compareAscii(a.chunkName, b.chunkName),
  );

  danglingImports.sort(compareAscii);

  const sortedGraphNodes = Array.from(fileNameToChunkName.keys()).sort(compareAscii);
  const cycles = detectChunkGraphCyclesIterative(
    sortedGraphNodes,
    chunkGraphAdjacency,
    displayChunkNode,
  );

  const scopedModules: AnalyzedModuleEntry[] =
    ctrl.chunk === null
      ? allModules
      : allModules.filter((m) => m.chunkName === ctrl.chunk);

  let scopedJsRawBytes = 0;
  for (const c of analyzedChunks) {
    if (ctrl.chunk === null || c.chunkName === ctrl.chunk) {
      scopedJsRawBytes += c.rawBytes;
    }
  }

  // Group scoped modules into logical subtrees.
  const subtreeAccMap = new Map<
    string,
    {
      moduleCount: number;
      readonly chunks: Set<string>;
      renderedBytes: number;
      estimatedMinifiedBytes: number;
      estimatedGzipBytes: number;
    }
  >();
  for (const mod of scopedModules) {
    let acc = subtreeAccMap.get(mod.subtree);
    if (acc === undefined) {
      acc = {
        moduleCount: 0,
        chunks: new Set<string>(),
        renderedBytes: 0,
        estimatedMinifiedBytes: 0,
        estimatedGzipBytes: 0,
      };
      subtreeAccMap.set(mod.subtree, acc);
    }
    acc.moduleCount += 1;
    acc.chunks.add(mod.chunkName);
    acc.renderedBytes = safeAddByteCount(
      acc.renderedBytes,
      mod.renderedBytes,
      `subtree "${mod.subtree}" renderedBytes`,
    );
    acc.estimatedMinifiedBytes = safeAddByteCount(
      acc.estimatedMinifiedBytes,
      mod.estimatedMinifiedBytes,
      `subtree "${mod.subtree}" estimatedMinifiedBytes`,
    );
    acc.estimatedGzipBytes = safeAddByteCount(
      acc.estimatedGzipBytes,
      mod.estimatedGzipBytes,
      `subtree "${mod.subtree}" estimatedGzipBytes`,
    );
  }

  const subtrees: AnalyzedSubtreeEntry[] = [];
  for (const [subtree, acc] of subtreeAccMap.entries()) {
    subtrees.push({
      subtree,
      moduleCount: acc.moduleCount,
      chunks: Array.from(acc.chunks).sort(compareAscii),
      renderedBytes: acc.renderedBytes,
      renderedKb: safeBytesToDecimalKb(acc.renderedBytes),
      estimatedMinifiedBytes: acc.estimatedMinifiedBytes,
      estimatedMinifiedKb: safeBytesToDecimalKb(acc.estimatedMinifiedBytes),
      estimatedGzipBytes: acc.estimatedGzipBytes,
      estimatedGzipKb: safeBytesToDecimalKb(acc.estimatedGzipBytes),
      shareOfScopePct:
        scopedJsRawBytes > 0 ? round2((acc.estimatedMinifiedBytes / scopedJsRawBytes) * 100) : 0,
    });
  }
  subtrees.sort(
    (a, b) =>
      b.estimatedMinifiedBytes - a.estimatedMinifiedBytes ||
      b.renderedBytes - a.renderedBytes ||
      compareAscii(a.subtree, b.subtree),
  );

  const whyMatches =
    ctrl.why !== null
      ? buildWhyMatches(
          ctrl.why,
          scopedModules,
          validatedSnapshot.moduleInfos,
          entryChunkModuleIds,
          repoRootPrefixes,
        )
      : [];

  // Evaluate configured gates.
  const gateChecks: AnalyzeGateCheck[] = [];
  const gateFailures: string[] = [];

  if (ctrl.failOnBudget) {
    const ok = budgets.ok;
    const message = ok
      ? `Release budgets PASS (${budgets.evaluatedChunkCount} JS chunks + JS/CSS totals within ceilings).`
      : `Release budgets FAIL (${budgets.violations.length} violation(s)): ${budgets.violations[0]?.message ?? 'budget exceeded'}`;
    gateChecks.push({
      id: 'budget',
      ok,
      actual: budgets.violations.length,
      limit: 0,
      unit: 'violations',
      message,
    });
    if (!ok) {
      gateFailures.push(message);
    }
  }

  if (ctrl.failOnUnassigned) {
    const ok = unassignedModules.length === 0;
    const sampleNames = unassignedModules
      .slice(0, 3)
      .map((u) => `${u.id} [${u.chunkName}]`)
      .join(', ');
    const message = ok
      ? 'All non-entry src/** JS/TS modules are assigned to the 10 domain chunks.'
      : `Found ${unassignedModules.length} unassigned src/** JS/TS module(s) outside the 10 domain chunks: ${sampleNames}${unassignedModules.length > 3 ? ` (+${unassignedModules.length - 3} more)` : ''}.`;
    gateChecks.push({
      id: 'unassigned-modules',
      ok,
      actual: unassignedModules.length,
      limit: 0,
      unit: 'modules',
      message,
    });
    if (!ok) {
      gateFailures.push(message);
    }
  }

  if (ctrl.maxModuleKb !== null) {
    const exceedsExactDecimalKb = (bytes: number, limitKb: number): boolean => {
      if (!Number.isSafeInteger(bytes) || bytes < 0 || !Number.isFinite(limitKb)) {
        return false;
      }
      if (limitKb <= 0) {
        return bytes > 0;
      }
      const raw = limitKb.toString().toLowerCase();
      const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(raw);
      if (match === null) {
        return bytes > limitKb * 1000;
      }
      const digits = BigInt(`${match[1]!}${match[2] ?? ''}`);
      const fracLen = (match[2] ?? '').length;
      const exp = match[3] !== undefined ? Number.parseInt(match[3], 10) : 0;
      const shift = exp - fracLen + 3;
      if (shift >= 0) {
        return BigInt(bytes) > digits * 10n ** BigInt(shift);
      }
      return BigInt(bytes) * 10n ** BigInt(-shift) > digits;
    };

    let maxObservedBytes = 0;
    let largestMod: AnalyzedModuleEntry | null = null;
    let offendingCount = 0;
    for (const mod of scopedModules) {
      if (largestMod === null || mod.estimatedMinifiedBytes > maxObservedBytes) {
        maxObservedBytes = mod.estimatedMinifiedBytes;
        largestMod = mod;
      }
      if (exceedsExactDecimalKb(mod.estimatedMinifiedBytes, ctrl.maxModuleKb)) {
        offendingCount += 1;
      }
    }
    const maxObservedKb = maxObservedBytes / 1000;
    const ok = offendingCount === 0;
    const scopeLabel = ctrl.chunk !== null ? `chunk "${ctrl.chunk}"` : 'all JS chunks';
    const limitFitsTwoDecimals = Number(ctrl.maxModuleKb.toFixed(2)) === ctrl.maxModuleKb;
    const limitLabel =
      ctrl.maxModuleKb >= 0.01 && limitFitsTwoDecimals
        ? ctrl.maxModuleKb.toFixed(2)
        : String(ctrl.maxModuleKb);
    const observedLabel =
      maxObservedBytes > 0 && maxObservedKb < 0.01
        ? String(maxObservedKb)
        : maxObservedBytes % 10 !== 0 &&
            (!limitFitsTwoDecimals ||
              (ok && Number(maxObservedKb.toFixed(2)) > ctrl.maxModuleKb) ||
              (!ok &&
                (Number(maxObservedKb.toFixed(2)) <= ctrl.maxModuleKb ||
                  maxObservedKb - ctrl.maxModuleKb < 0.01)))
          ? maxObservedKb.toFixed(3)
          : maxObservedKb.toFixed(2);
    const message = ok
      ? `All modules in ${scopeLabel} are <= ${limitLabel} kB (max: ${observedLabel} kB).`
      : `${offendingCount} module(s) in ${scopeLabel} exceed ${limitLabel} kB (largest: ${largestMod?.id ?? 'unknown'} at ${observedLabel} kB in ${largestMod?.chunkName ?? 'unknown'}).`;
    gateChecks.push({
      id: 'max-module-kb',
      ok,
      actual: maxObservedKb,
      limit: ctrl.maxModuleKb,
      unit: 'kB',
      message,
    });
    if (!ok) {
      gateFailures.push(message);
    }
  }

  const gatesOk = gateFailures.length === 0;
  const graphOk = cycles.length === 0 && danglingImports.length === 0;

  return {
    ok: gatesOk && graphOk,
    schemaVersion: 1,
    repoRoot: validatedSnapshot.repoRoot,
    metadata: validatedSnapshot.metadata,
    buildDurationMs: validatedSnapshot.buildDurationMs,
    filters: {
      chunk: ctrl.chunk,
      top: ctrl.top,
      why: ctrl.why,
      maxModuleKb: ctrl.maxModuleKb,
      failOnBudget: ctrl.failOnBudget,
      failOnUnassigned: ctrl.failOnUnassigned,
    },
    totals: {
      jsChunkCount: analyzedChunks.length,
      assetCount: nonJsAssets.length,
      moduleCount: allModules.length,
      scopedModuleCount: scopedModules.length,
      jsRawBytes: totalJsRawBytes,
      jsDecimalKb: safeBytesToDecimalKb(totalJsRawBytes),
      jsGzipBytes: totalJsGzipBytes,
      jsGzipDecimalKb: safeBytesToDecimalKb(totalJsGzipBytes),
      cssRawBytes: totalCssRawBytes,
      cssDecimalKb: safeBytesToDecimalKb(totalCssRawBytes),
      cssGzipBytes: totalCssGzipBytes,
      cssGzipDecimalKb: safeBytesToDecimalKb(totalCssGzipBytes),
      totalRawBytes,
      totalDecimalKb: safeBytesToDecimalKb(totalRawBytes),
      totalGzipBytes,
      totalGzipDecimalKb: safeBytesToDecimalKb(totalGzipBytes),
    },
    chunks: analyzedChunks,
    modules: scopedModules,
    subtrees,
    whyMatches,
    chunkGraph: {
      chunkCount: analyzedChunks.length,
      staticEdgeCount,
      dynamicEdgeCount,
      cycles,
      danglingImports,
      unassignedModules,
    },
    budgets,
    gates: {
      ok: gatesOk,
      checks: gateChecks,
      failures: gateFailures,
    },
  };
}

function readOptionalPackageMetadata(
  resolvedRepoRoot: string,
  viteVersion: string,
): AnalyzeSnapshotPackageMetadata {
  const pkgPath = path.join(resolvedRepoRoot, 'package.json');
  const ancestor = findForbiddenSymlinkAncestor(pkgPath);
  if (ancestor.kind === 'symlink') {
    throw new Error(
      `Refusing package.json "${pkgPath}": traverses forbidden symbolic link/junction ancestor "${ancestor.ancestor}".`,
    );
  }
  if (ancestor.kind === 'error') {
    throw new Error(
      `Refusing package.json "${pkgPath}": failed ancestor inspection at "${ancestor.ancestor}": ${ancestor.message}`,
    );
  }

  let packageName = 'nightcodex';
  let packageVersion = '0.0.0';
  let phaserVersion = 'unknown';

  const readRes = readRegularFileSafeBounded({
    filePath: pkgPath,
    maxBytes: MAX_PACKAGE_JSON_BYTES,
    minBytes: 1,
    label: 'package.json',
  });
  if (!readRes.ok) {
    if (readRes.code === 'ENOENT') {
      return { packageName, packageVersion, base: './', phaserVersion, viteVersion };
    }
    throw new Error(`Invalid package.json metadata at "${pkgPath}": ${readRes.error}`);
  }

  let text: string;
  try {
    text = STRICT_UTF8_DECODER.decode(readRes.buffer);
  } catch (err: unknown) {
    throw new Error(`Invalid package.json UTF-8 at "${pkgPath}": ${formatUnknownError(err)}`);
  }
  if (text.startsWith('\uFEFF')) {
    throw new Error(`Invalid package.json at "${pkgPath}": UTF-8 BOM is forbidden.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err: unknown) {
    throw new Error(`Invalid package.json JSON at "${pkgPath}": ${formatUnknownError(err)}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Invalid package.json at "${pkgPath}": root must be a plain object.`);
  }
  if (typeof parsed['name'] === 'string' && parsed['name'].trim().length > 0) {
    packageName = parsed['name'].trim();
  }
  if (typeof parsed['version'] === 'string' && parsed['version'].trim().length > 0) {
    packageVersion = parsed['version'].trim();
  }
  const deps = parsed['dependencies'];
  if (
    isPlainObject(deps) &&
    hasOwn(deps, 'phaser') &&
    typeof deps['phaser'] === 'string' &&
    deps['phaser'].trim().length > 0
  ) {
    phaserVersion = deps['phaser'].trim();
  }

  return {
    packageName,
    packageVersion,
    base: './',
    phaserVersion,
    viteVersion,
  };
}

export async function analyzeReleaseBundle(
  options: AnalyzeReleaseOptions = {},
): Promise<ReleaseAnalyzeReport> {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid analyzeReleaseBundle options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }

  const rawRepoRoot = readPropSafe(rawOptions, 'repoRoot', 'options');
  const rawSignal = readPropSafe(rawOptions, 'signal', 'options');
  const ctrl = snapshotAndValidateControlOptions(rawOptions, 'options');
  const validatedSignal = assertOptionalAbortSignal(rawSignal, 'signal');

  const checkAborted = (stage: string): void => {
    if (validatedSignal?.aborted) {
      throw new Error(`Release bundle analysis aborted by signal (${stage}).`);
    }
  };
  checkAborted('before repo validation');

  const resolvedRepoRoot =
    rawRepoRoot !== undefined ? assertExistingSafeRepoRootDir(rawRepoRoot) : assertExistingSafeRepoRootDir(REPO_ROOT);

  const configFile = path.join(resolvedRepoRoot, 'vite.config.ts');
  const cfgAncestor = findForbiddenSymlinkAncestor(configFile);
  if (cfgAncestor.kind === 'symlink') {
    throw new Error(
      `Refusing vite.config.ts "${configFile}": traverses forbidden symbolic link/junction ancestor "${cfgAncestor.ancestor}".`,
    );
  }
  if (cfgAncestor.kind === 'error') {
    throw new Error(
      `Refusing vite.config.ts "${configFile}": failed ancestor inspection at "${cfgAncestor.ancestor}": ${cfgAncestor.message}`,
    );
  }
  let cfgStat: fs.Stats;
  try {
    cfgStat = fs.lstatSync(configFile);
  } catch (err: unknown) {
    throw new Error(`Missing or unreadable Vite config "${configFile}": ${formatUnknownError(err)}`);
  }
  if (cfgStat.isSymbolicLink() || !cfgStat.isFile()) {
    throw new Error(`Refusing vite.config.ts "${configFile}": must be a regular non-symlink file.`);
  }

  checkAborted('before vite import');
  const viteModule = await loadViteModule();
  checkAborted('after vite import');

  const baseMeta = readOptionalPackageMetadata(resolvedRepoRoot, viteModule.version);

  const loadedConfig = await viteModule.loadConfigFromFile(
    { command: 'build', mode: 'production' },
    configFile,
    resolvedRepoRoot,
    'silent',
    undefined,
    'native',
  );
  checkAborted('after config load');
  if (loadedConfig === null) {
    throw new Error(`Failed to load Vite config from "${configFile}".`);
  }

  const loadedUserConfig: UserConfig = loadedConfig.config;
  const rawBase = loadedUserConfig.base;
  let resolvedBase = rawBase === undefined ? '/' : rawBase === '' ? './' : rawBase;

  interface RawCapturedAsset {
    readonly fileName: string;
    readonly buffer: Buffer;
  }

  const captured: {
    chunks: RolldownSnapshotChunk[] | null;
    rawAssets: RawCapturedAsset[] | null;
    moduleInfos: RolldownSnapshotModuleInfo[] | null;
    originalBytesByModId: Map<string, number>;
  } = {
    chunks: null,
    rawAssets: null,
    moduleInfos: null,
    originalBytesByModId: new Map<string, number>(),
  };

  const capturePlugin: Plugin = {
    name: 'nightcodex-release-analyze-capture',
    enforce: 'post',
    config: {
      order: 'post',
      handler() {
        return {
          build: {
            watch: null,
            write: false,
            emptyOutDir: false,
            copyPublicDir: false,
            reportCompressedSize: false,
          },
        };
      },
    },
    configResolved(resolved): void {
      if (resolved.build.write !== false) {
        throw new Error(
          'Refusing non-read-only Vite build during release analysis: resolved build.write must be false.',
        );
      }
      if (typeof resolved.base === 'string' && resolved.base.length > 0) {
        resolvedBase = resolved.base;
      }
    },
    generateBundle: {
      order: 'post',
      handler(_outputOptions, bundle): void {
        checkAborted('inside generateBundle');

        interface MutableCapturedModule {
          readonly id: string;
          readonly renderedLength: number;
          readonly code: string | null;
          originalBytes: number | null;
        }
        const chunksOut: Array<Omit<RolldownSnapshotChunk, 'modules'> & { readonly modules: MutableCapturedModule[] }> = [];
        const rawAssetsOut: RawCapturedAsset[] = [];
        const seedModuleIds = new Set<string>();

        const bundleKeys = Object.keys(bundle).sort(compareAscii);
        for (const key of bundleKeys) {
          const item: Rolldown.OutputAsset | Rolldown.OutputChunk | undefined = bundle[key];
          if (item === undefined) {
            continue;
          }
          if (item.type === 'chunk') {
            const modulesOut: MutableCapturedModule[] = [];
            const modKeys = Object.keys(item.modules).sort(compareAscii);
            for (const modId of modKeys) {
              seedModuleIds.add(modId);
              const rendered = item.modules[modId];
              if (rendered === undefined) {
                continue;
              }
              modulesOut.push({
                id: modId,
                renderedLength:
                  typeof rendered.renderedLength === 'number' && Number.isFinite(rendered.renderedLength)
                    ? rendered.renderedLength
                    : 0,
                code: typeof rendered.code === 'string' ? rendered.code : null,
                originalBytes: null,
              });
            }
            if (typeof item.facadeModuleId === 'string' && item.facadeModuleId.length > 0) {
              seedModuleIds.add(item.facadeModuleId);
            }
            const importsCopy: string[] = [];
            if (isSafeArray(item.imports)) {
              for (let idx = 0; idx < item.imports.length; idx += 1) {
                const imp = item.imports[idx];
                if (typeof imp === 'string') {
                  importsCopy.push(imp);
                }
              }
            }
            const dynImportsCopy: string[] = [];
            if (isSafeArray(item.dynamicImports)) {
              for (let idx = 0; idx < item.dynamicImports.length; idx += 1) {
                const imp = item.dynamicImports[idx];
                if (typeof imp === 'string') {
                  dynImportsCopy.push(imp);
                }
              }
            }
            chunksOut.push({
              fileName: item.fileName,
              name: item.name,
              isEntry: item.isEntry === true,
              isDynamicEntry: item.isDynamicEntry === true,
              code: typeof item.code === 'string' ? item.code : '',
              imports: importsCopy,
              dynamicImports: dynImportsCopy,
              modules: modulesOut,
            });
          } else if (item.type === 'asset') {
            const buf =
              typeof item.source === 'string'
                ? Buffer.from(item.source, 'utf8')
                : Buffer.from(item.source);
            rawAssetsOut.push({
              fileName: item.fileName,
              buffer: buf,
            });
          }
        }

        // Gather complete module graph iteratively (including entry index.html & barrel importers).
        if (typeof this.getModuleIds === 'function') {
          for (const modId of this.getModuleIds()) {
            if (typeof modId === 'string' && modId.length > 0) {
              seedModuleIds.add(modId);
            }
          }
        }

        const visitedInfos = new Set<string>();
        const infoQueue = Array.from(seedModuleIds).sort(compareAscii);
        const infosOut: RolldownSnapshotModuleInfo[] = [];

        for (let head = 0; head < infoQueue.length; head += 1) {
          const id = infoQueue[head]!;
          if (visitedInfos.has(id)) {
            continue;
          }
          visitedInfos.add(id);
          const info = this.getModuleInfo(id);
          if (info === null) {
            continue;
          }
          const copyIds = (rawList: readonly string[] | undefined): string[] => {
            const out: string[] = [];
            if (!isSafeArray(rawList)) {
              return out;
            }
            for (let k = 0; k < rawList.length; k += 1) {
              const entry = rawList[k];
              if (typeof entry === 'string' && entry.length > 0) {
                out.push(entry);
                if (!visitedInfos.has(entry)) {
                  infoQueue.push(entry);
                }
              }
            }
            return out;
          };
          const importers = copyIds(info.importers);
          const dynamicImporters = copyIds(info.dynamicImporters);
          const importedIds = copyIds(info.importedIds);
          const dynamicallyImportedIds = copyIds(info.dynamicallyImportedIds);
          const origBytes =
            typeof info.code === 'string' ? Buffer.byteLength(info.code, 'utf8') : null;
          if (origBytes !== null) {
            captured.originalBytesByModId.set(id, origBytes);
          }

          infosOut.push({
            id,
            isEntry: info.isEntry === true,
            importers,
            dynamicImporters,
            importedIds,
            dynamicallyImportedIds,
            originalBytes: origBytes,
          });
        }

        for (const chunk of chunksOut) {
          for (const mod of chunk.modules) {
            mod.originalBytes = captured.originalBytesByModId.get(mod.id) ?? null;
          }
        }

        captured.chunks = chunksOut;
        captured.rawAssets = rawAssetsOut;
        captured.moduleInfos = infosOut;
      },
    },
  };

  const existingPlugins = loadedUserConfig.plugins;
  const mergedPlugins =
    existingPlugins === undefined
      ? [capturePlugin]
      : isSafeArray(existingPlugins)
        ? [...existingPlugins, capturePlugin]
        : [existingPlugins, capturePlugin];

  const startMs = performance.now();
  const buildResult = await viteModule.build({
    ...loadedUserConfig,
    root: resolvedRepoRoot,
    configFile: false,
    plugins: mergedPlugins,
    logLevel: 'silent',
    build: {
      ...(loadedUserConfig.build ?? {}),
      watch: null,
      write: false,
      emptyOutDir: false,
      copyPublicDir: false,
      reportCompressedSize: false,
    },
  });
  const buildDurationMs = round2(performance.now() - startMs);
  checkAborted('after in-memory vite build');

  // Prefer final post-buildPlugins output returned by vite.build (captures manifest/license/post-assets too)
  const extractFinalFromBuildResult = (
    res: unknown,
  ): { readonly chunks: RolldownSnapshotChunk[]; readonly rawAssets: RawCapturedAsset[] } | null => {
    const outputs: unknown[] = isSafeArray(res) ? Array.from(res) : [res];
    const chunksOut: RolldownSnapshotChunk[] = [];
    const rawAssetsOut: RawCapturedAsset[] = [];
    let sawOutput = false;
    for (const outObj of outputs) {
      if (!isPlainObject(outObj) || !isSafeArray(outObj['output'])) {
        continue;
      }
      sawOutput = true;
      const items = outObj['output'];
      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx] as Rolldown.OutputAsset | Rolldown.OutputChunk | undefined;
        if (item === undefined || !isPlainObject(item)) {
          continue;
        }
        if (item.type === 'chunk') {
          const modulesOut: RolldownSnapshotModule[] = [];
          const modKeys = Object.keys(item.modules).sort(compareAscii);
          for (const modId of modKeys) {
            const rendered = item.modules[modId];
            if (rendered === undefined) {
              continue;
            }
            modulesOut.push({
              id: modId,
              renderedLength:
                typeof rendered.renderedLength === 'number' && Number.isFinite(rendered.renderedLength)
                  ? rendered.renderedLength
                  : 0,
              code: typeof rendered.code === 'string' ? rendered.code : null,
              originalBytes: captured.originalBytesByModId.get(modId) ?? null,
            });
          }
          const importsCopy: string[] = [];
          if (isSafeArray(item.imports)) {
            for (let k = 0; k < item.imports.length; k += 1) {
              const imp = item.imports[k];
              if (typeof imp === 'string') {
                importsCopy.push(imp);
              }
            }
          }
          const dynImportsCopy: string[] = [];
          if (isSafeArray(item.dynamicImports)) {
            for (let k = 0; k < item.dynamicImports.length; k += 1) {
              const imp = item.dynamicImports[k];
              if (typeof imp === 'string') {
                dynImportsCopy.push(imp);
              }
            }
          }
          chunksOut.push({
            fileName: item.fileName,
            name: item.name,
            isEntry: item.isEntry === true,
            isDynamicEntry: item.isDynamicEntry === true,
            code: typeof item.code === 'string' ? item.code : '',
            imports: importsCopy,
            dynamicImports: dynImportsCopy,
            modules: modulesOut,
          });
        } else if (item.type === 'asset') {
          const buf =
            typeof item.source === 'string'
              ? Buffer.from(item.source, 'utf8')
              : Buffer.from(item.source);
          rawAssetsOut.push({
            fileName: item.fileName,
            buffer: buf,
          });
        }
      }
    }
    return sawOutput ? { chunks: chunksOut, rawAssets: rawAssetsOut } : null;
  };

  const finalExtracted = extractFinalFromBuildResult(buildResult);
  const finalChunks = finalExtracted?.chunks ?? captured.chunks;
  const finalRawAssets = finalExtracted?.rawAssets ?? captured.rawAssets;
  const finalModuleInfos = captured.moduleInfos;

  if (finalChunks === null || finalRawAssets === null || finalModuleInfos === null) {
    throw new Error(
      'In-memory Vite/Rolldown bundle capture failed: generateBundle hook did not produce bundle output.',
    );
  }

  // Compress selected final assets ONCE (never twice across generateBundle + final buildResult).
  const finalAssets: RolldownSnapshotAsset[] = finalRawAssets.map((asset) => ({
    fileName: asset.fileName,
    rawBytes: asset.buffer.byteLength,
    gzipBytes: zlib.gzipSync(asset.buffer, { level: 9 }).byteLength,
  }));

  return analyzeRolldownSnapshot(
    {
      repoRoot: resolvedRepoRoot,
      extraRootPrefixes: [safeRealpath(resolvedRepoRoot)],
      metadata: {
        ...baseMeta,
        base: resolvedBase,
      },
      chunks: finalChunks,
      assets: finalAssets,
      moduleInfos: finalModuleInfos,
      buildDurationMs,
    },
    {
      chunk: ctrl.chunk,
      top: ctrl.top,
      why: ctrl.why,
      failOnBudget: ctrl.failOnBudget,
      failOnUnassigned: ctrl.failOnUnassigned,
      maxModuleKb: ctrl.maxModuleKb,
      budgets: ctrl.budgets,
    },
  );
}

export function formatAnalyzeUsage(): string {
  return [
    'Usage: node --import ./tools/balance/ts-loader.mjs tools/release/analyze.ts [options]',
    '',
    'Zero-disk-write Vite/Rolldown module-level bundle size attribution, subtree breakdown,',
    'shortest importer-chain tracer (--why), and chunk-placement/cycle auditor.',
    '',
    'Options:',
    '  --chunk <name>                 Scope Top Modules, Top Subtrees, --why & --max-module-kb to a single JS chunk',
    `  --top <1..${MAX_ANALYZE_TOP}>                 Max rows in Top Modules & Top Subtrees tables (default: ${DEFAULT_ANALYZE_TOP})`,
    `  --why <query>                  Case-insensitive module ID substring; trace shortest importer chain (<= ${MAX_WHY_QUERY_LENGTH} chars)`,
    '  --fail-on-budget               Fail (exit 1) if DEFAULT_RELEASE_BUDGETS has any violation',
    '  --fail-on-unassigned           Fail (exit 1) if any non-entry src/** JS/TS module falls outside the 10 domain chunks',
    '  --max-module-kb <kB>           Fail (exit 1) if any scoped module estimatedMinifiedKb exceeds <kB>',
    '  --format <human|json|markdown> Output format (default: human; mutually exclusive with --json)',
    '  --json                         Emit machine-readable ReleaseAnalyzeReport JSON to stdout',
    '  -h, --help                     Show this help message',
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
  return cleaned.length === 0 ? 'n/a' : `\`${cleaned}\``;
}

function sanitizeMdTableCodeCell(raw: unknown): string {
  const cleaned = stripMdControls(raw)
    .replace(/`/g, "'")
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\\+\|?|\|/g, (match) =>
      match.endsWith('|') ? `${match.slice(0, -1)}${match.slice(0, -1)}\\|` : match,
    );
  return cleaned.length === 0 ? 'n/a' : `\`${cleaned}\``;
}

function sanitizeMdTableCell(raw: unknown): string {
  const escaped = sanitizeMdPlainText(raw);
  return escaped.length === 0 ? '-' : escaped;
}

function formatFixed(value: unknown, digits: 1 | 2): string {
  return formatFiniteFixedNoNegZero(value, digits);
}

function formatDurationMs(value: unknown, digits: 1 | 2): string {
  const formatted = formatFixed(value, digits);
  return formatted === 'n/a' ? 'n/a' : `${formatted} ms`;
}

function formatSignedHeadroomKb(rawHeadroomBytes: number): string {
  if (!Number.isFinite(rawHeadroomBytes)) {
    return 'n/a';
  }
  const kb = bytesToDecimalKb(rawHeadroomBytes);
  const absFixed = formatFixed(Math.abs(kb), 2);
  if (rawHeadroomBytes > 0) {
    return absFixed === '0.00' ? '+<0.01' : `+${absFixed}`;
  }
  if (rawHeadroomBytes < 0) {
    return absFixed === '0.00' ? '-<0.01' : `-${absFixed}`;
  }
  return '0.00';
}

function createAnalyzeHostPathRedactor(repoRoot: string | null): (raw: string) => string {
  return createMarkdownHostPathRedactor(
    [{ path: repoRoot, token: '<repoRoot>' }],
    process.platform === 'win32',
  );
}

interface SnapshottedAnalyzeReport {
  readonly ok: boolean;
  readonly repoRoot: string | null;
  readonly metadata: AnalyzeSnapshotPackageMetadata;
  readonly buildDurationMs: number;
  readonly filters: ReleaseAnalyzeReport['filters'];
  readonly totals: ReleaseAnalyzeReport['totals'];
  readonly chunks: readonly AnalyzedChunkEntry[];
  readonly modules: readonly AnalyzedModuleEntry[];
  readonly subtrees: readonly AnalyzedSubtreeEntry[];
  readonly whyMatches: readonly AnalyzedWhyMatch[];
  readonly chunkGraph: AnalyzeChunkGraphAudit;
  readonly budgets: {
    readonly ok: boolean;
    readonly evaluatedChunkCount: number;
    readonly violationMessages: readonly string[];
  };
  readonly gates: {
    readonly ok: boolean;
    readonly checks: readonly AnalyzeGateCheck[];
    readonly failures: readonly string[];
  };
}

function toSafeNum(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? normalizeZero(value) : fallback;
}

function assertReqPlainObj(
  container: Readonly<Record<string, unknown>>,
  key: string,
  label: string,
): Readonly<Record<string, unknown>> {
  const val = readPropSafe(container, key, label);
  if (!isPlainObject(val)) {
    throw new Error(`Invalid ${label}.${key} "${formatUntrustedValue(val)}" (expected plain object).`);
  }
  return val;
}

function assertReqBool(
  container: Readonly<Record<string, unknown>>,
  key: string,
  label: string,
): boolean {
  const val = readPropSafe(container, key, label);
  if (typeof val !== 'boolean') {
    throw new Error(`Invalid ${label}.${key} "${formatUntrustedValue(val)}" (expected boolean).`);
  }
  return val;
}

function snapshotDenseArrayOfStringsForReport(raw: unknown, label: string): readonly string[] {
  const entries = readDenseArraySafe(raw, label);
  const out: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const item: unknown = entries[i];
    out.push(typeof item === 'string' ? item : formatUntrustedValue(item));
  }
  return out;
}

function assertOptionalNullOrString(val: unknown, label: string): string | null {
  if (val === null || val === undefined) {
    return null;
  }
  if (typeof val !== 'string') {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(val)}" (expected string or null).`);
  }
  return val.length > 0 ? val : null;
}

function assertOptionalNullOrFiniteNum(val: unknown, label: string): number | null {
  if (val === null || val === undefined) {
    return null;
  }
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`Invalid ${label} "${formatUntrustedValue(val)}" (expected finite number or null).`);
  }
  return normalizeZero(val);
}

function snapshotAnalyzeReport(rawReport: unknown): SnapshottedAnalyzeReport {
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release analyze report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const ok = assertReqBool(rawReport, 'ok', 'report');
  const repoRoot = assertOptionalNullOrString(readPropSafe(rawReport, 'repoRoot', 'report'), 'report.repoRoot');
  const buildDurationMs = toSafeNum(readPropSafe(rawReport, 'buildDurationMs', 'report'), Number.NaN);

  const metaRaw = assertReqPlainObj(rawReport, 'metadata', 'report');
  const metadata: AnalyzeSnapshotPackageMetadata = {
    packageName: formatUntrustedValue(readPropSafe(metaRaw, 'packageName', 'report.metadata')),
    packageVersion: formatUntrustedValue(readPropSafe(metaRaw, 'packageVersion', 'report.metadata')),
    base: formatUntrustedValue(readPropSafe(metaRaw, 'base', 'report.metadata')),
    phaserVersion: formatUntrustedValue(readPropSafe(metaRaw, 'phaserVersion', 'report.metadata')),
    viteVersion: formatUntrustedValue(readPropSafe(metaRaw, 'viteVersion', 'report.metadata')),
  };

  const filtersRaw = assertReqPlainObj(rawReport, 'filters', 'report');
  const rawFilterTop = readPropSafe(filtersRaw, 'top', 'report.filters');
  if (rawFilterTop !== undefined && (typeof rawFilterTop !== 'number' || !Number.isSafeInteger(rawFilterTop) || rawFilterTop < 1 || rawFilterTop > MAX_ANALYZE_TOP)) {
    throw new Error(
      `Invalid report.filters.top "${formatUntrustedValue(rawFilterTop)}" (expected integer in [1, ${MAX_ANALYZE_TOP}]).`,
    );
  }
  const filters: ReleaseAnalyzeReport['filters'] = {
    chunk: assertOptionalNullOrString(readPropSafe(filtersRaw, 'chunk', 'report.filters'), 'report.filters.chunk'),
    top: rawFilterTop ?? DEFAULT_ANALYZE_TOP,
    why: assertOptionalNullOrString(readPropSafe(filtersRaw, 'why', 'report.filters'), 'report.filters.why'),
    maxModuleKb: assertOptionalNullOrFiniteNum(
      readPropSafe(filtersRaw, 'maxModuleKb', 'report.filters'),
      'report.filters.maxModuleKb',
    ),
    failOnBudget: assertReqBool(filtersRaw, 'failOnBudget', 'report.filters'),
    failOnUnassigned: assertReqBool(filtersRaw, 'failOnUnassigned', 'report.filters'),
  };

  const totalsRaw = assertReqPlainObj(rawReport, 'totals', 'report');
  const totals: ReleaseAnalyzeReport['totals'] = {
    jsChunkCount: toSafeNum(readPropSafe(totalsRaw, 'jsChunkCount', 'report.totals')),
    assetCount: toSafeNum(readPropSafe(totalsRaw, 'assetCount', 'report.totals')),
    moduleCount: toSafeNum(readPropSafe(totalsRaw, 'moduleCount', 'report.totals')),
    scopedModuleCount: toSafeNum(readPropSafe(totalsRaw, 'scopedModuleCount', 'report.totals')),
    jsRawBytes: toSafeNum(readPropSafe(totalsRaw, 'jsRawBytes', 'report.totals')),
    jsDecimalKb: toSafeNum(readPropSafe(totalsRaw, 'jsDecimalKb', 'report.totals'), Number.NaN),
    jsGzipBytes: toSafeNum(readPropSafe(totalsRaw, 'jsGzipBytes', 'report.totals')),
    jsGzipDecimalKb: toSafeNum(readPropSafe(totalsRaw, 'jsGzipDecimalKb', 'report.totals'), Number.NaN),
    cssRawBytes: toSafeNum(readPropSafe(totalsRaw, 'cssRawBytes', 'report.totals')),
    cssDecimalKb: toSafeNum(readPropSafe(totalsRaw, 'cssDecimalKb', 'report.totals'), Number.NaN),
    cssGzipBytes: toSafeNum(readPropSafe(totalsRaw, 'cssGzipBytes', 'report.totals')),
    cssGzipDecimalKb: toSafeNum(readPropSafe(totalsRaw, 'cssGzipDecimalKb', 'report.totals'), Number.NaN),
    totalRawBytes: toSafeNum(readPropSafe(totalsRaw, 'totalRawBytes', 'report.totals')),
    totalDecimalKb: toSafeNum(readPropSafe(totalsRaw, 'totalDecimalKb', 'report.totals'), Number.NaN),
    totalGzipBytes: toSafeNum(readPropSafe(totalsRaw, 'totalGzipBytes', 'report.totals')),
    totalGzipDecimalKb: toSafeNum(readPropSafe(totalsRaw, 'totalGzipDecimalKb', 'report.totals'), Number.NaN),
  };

  const chunkEntries = readDenseArraySafe(readPropSafe(rawReport, 'chunks', 'report'), 'report.chunks');
  const chunks: AnalyzedChunkEntry[] = [];
  for (let i = 0; i < chunkEntries.length; i += 1) {
    const c: unknown = chunkEntries[i];
    if (!isPlainObject(c)) {
      throw new Error(`Invalid report.chunks[${i}] (expected plain object).`);
    }
    const label = `report.chunks[${i}]`;
    chunks.push({
      chunkName: formatUntrustedValue(readPropSafe(c, 'chunkName', label)),
      fileName: formatUntrustedValue(readPropSafe(c, 'fileName', label)),
      isEntry: assertReqBool(c, 'isEntry', label),
      isDynamicEntry: assertReqBool(c, 'isDynamicEntry', label),
      isDomainChunk: assertReqBool(c, 'isDomainChunk', label),
      rawBytes: toSafeNum(readPropSafe(c, 'rawBytes', label)),
      decimalKb: toSafeNum(readPropSafe(c, 'decimalKb', label), Number.NaN),
      gzipBytes: toSafeNum(readPropSafe(c, 'gzipBytes', label)),
      gzipDecimalKb: toSafeNum(readPropSafe(c, 'gzipDecimalKb', label), Number.NaN),
      moduleCount: toSafeNum(readPropSafe(c, 'moduleCount', label)),
      renderedBytes: toSafeNum(readPropSafe(c, 'renderedBytes', label)),
      staticImports: snapshotDenseArrayOfStringsForReport(readPropSafe(c, 'staticImports', label), `${label}.staticImports`),
      dynamicImports: snapshotDenseArrayOfStringsForReport(readPropSafe(c, 'dynamicImports', label), `${label}.dynamicImports`),
      rawBudgetBytes: toSafeNum(readPropSafe(c, 'rawBudgetBytes', label)),
      gzipBudgetBytes: toSafeNum(readPropSafe(c, 'gzipBudgetBytes', label)),
      rawHeadroomBytes: toSafeNum(readPropSafe(c, 'rawHeadroomBytes', label), Number.NaN),
      gzipHeadroomBytes: toSafeNum(readPropSafe(c, 'gzipHeadroomBytes', label), Number.NaN),
      overBudget: assertReqBool(c, 'overBudget', label),
      unassignedSrcModules: snapshotDenseArrayOfStringsForReport(
        readPropSafe(c, 'unassignedSrcModules', label),
        `${label}.unassignedSrcModules`,
      ),
    });
  }

  const moduleEntries = readDenseArraySafe(readPropSafe(rawReport, 'modules', 'report'), 'report.modules');
  const modules: AnalyzedModuleEntry[] = [];
  for (let i = 0; i < moduleEntries.length; i += 1) {
    const m: unknown = moduleEntries[i];
    if (!isPlainObject(m)) {
      throw new Error(`Invalid report.modules[${i}] (expected plain object).`);
    }
    const label = `report.modules[${i}]`;
    const origBytes = assertOptionalNullOrFiniteNum(
      readPropSafe(m, 'originalBytes', label),
      `${label}.originalBytes`,
    );
    modules.push({
      id: formatUntrustedValue(readPropSafe(m, 'id', label)),
      chunkName: formatUntrustedValue(readPropSafe(m, 'chunkName', label)),
      fileName: formatUntrustedValue(readPropSafe(m, 'fileName', label)),
      subtree: formatUntrustedValue(readPropSafe(m, 'subtree', label)),
      renderedBytes: toSafeNum(readPropSafe(m, 'renderedBytes', label)),
      renderedKb: toSafeNum(readPropSafe(m, 'renderedKb', label), Number.NaN),
      originalBytes: origBytes,
      estimatedMinifiedBytes: toSafeNum(readPropSafe(m, 'estimatedMinifiedBytes', label)),
      estimatedMinifiedKb: toSafeNum(readPropSafe(m, 'estimatedMinifiedKb', label), Number.NaN),
      estimatedGzipBytes: toSafeNum(readPropSafe(m, 'estimatedGzipBytes', label)),
      estimatedGzipKb: toSafeNum(readPropSafe(m, 'estimatedGzipKb', label), Number.NaN),
      shareOfChunkPct: toSafeNum(readPropSafe(m, 'shareOfChunkPct', label), Number.NaN),
      shareOfTotalJsPct: toSafeNum(readPropSafe(m, 'shareOfTotalJsPct', label), Number.NaN),
      isUnassignedSrc: assertReqBool(m, 'isUnassignedSrc', label),
    });
  }

  const subtreeEntries = readDenseArraySafe(readPropSafe(rawReport, 'subtrees', 'report'), 'report.subtrees');
  const subtrees: AnalyzedSubtreeEntry[] = [];
  for (let i = 0; i < subtreeEntries.length; i += 1) {
    const s: unknown = subtreeEntries[i];
    if (!isPlainObject(s)) {
      throw new Error(`Invalid report.subtrees[${i}] (expected plain object).`);
    }
    const label = `report.subtrees[${i}]`;
    subtrees.push({
      subtree: formatUntrustedValue(readPropSafe(s, 'subtree', label)),
      moduleCount: toSafeNum(readPropSafe(s, 'moduleCount', label)),
      chunks: snapshotDenseArrayOfStringsForReport(readPropSafe(s, 'chunks', label), `${label}.chunks`),
      renderedBytes: toSafeNum(readPropSafe(s, 'renderedBytes', label)),
      renderedKb: toSafeNum(readPropSafe(s, 'renderedKb', label), Number.NaN),
      estimatedMinifiedBytes: toSafeNum(readPropSafe(s, 'estimatedMinifiedBytes', label)),
      estimatedMinifiedKb: toSafeNum(readPropSafe(s, 'estimatedMinifiedKb', label), Number.NaN),
      estimatedGzipBytes: toSafeNum(readPropSafe(s, 'estimatedGzipBytes', label)),
      estimatedGzipKb: toSafeNum(readPropSafe(s, 'estimatedGzipKb', label), Number.NaN),
      shareOfScopePct: toSafeNum(readPropSafe(s, 'shareOfScopePct', label), Number.NaN),
    });
  }

  const whyEntries = readDenseArraySafe(readPropSafe(rawReport, 'whyMatches', 'report'), 'report.whyMatches');
  const whyMatches: AnalyzedWhyMatch[] = [];
  for (let i = 0; i < whyEntries.length; i += 1) {
    const w: unknown = whyEntries[i];
    if (!isPlainObject(w)) {
      throw new Error(`Invalid report.whyMatches[${i}] (expected plain object).`);
    }
    const label = `report.whyMatches[${i}]`;
    const chainEntries = readDenseArraySafe(readPropSafe(w, 'chain', label), `${label}.chain`);
    const chain: AnalyzedWhyHop[] = [];
    for (let j = 0; j < chainEntries.length; j += 1) {
      const hop: unknown = chainEntries[j];
      if (!isPlainObject(hop)) {
        throw new Error(`Invalid ${label}.chain[${j}] (expected plain object).`);
      }
      const rawVia = readPropSafe(hop, 'via', `${label}.chain[${j}]`);
      const via: AnalyzedWhyHop['via'] =
        rawVia === 'dynamic' ? 'dynamic' : rawVia === 'static' ? 'static' : 'entry';
      chain.push({
        id: formatUntrustedValue(readPropSafe(hop, 'id', `${label}.chain[${j}]`)),
        via,
      });
    }
    whyMatches.push({
      id: formatUntrustedValue(readPropSafe(w, 'id', label)),
      chunkName: formatUntrustedValue(readPropSafe(w, 'chunkName', label)),
      fileName: formatUntrustedValue(readPropSafe(w, 'fileName', label)),
      renderedBytes: toSafeNum(readPropSafe(w, 'renderedBytes', label)),
      estimatedMinifiedBytes: toSafeNum(readPropSafe(w, 'estimatedMinifiedBytes', label)),
      estimatedMinifiedKb: toSafeNum(readPropSafe(w, 'estimatedMinifiedKb', label), Number.NaN),
      reachableFromEntry: assertReqBool(w, 'reachableFromEntry', label),
      depth: toSafeNum(readPropSafe(w, 'depth', label)),
      chain,
    });
  }

  const graphRaw = assertReqPlainObj(rawReport, 'chunkGraph', 'report');
  const unassignedEntries = readDenseArraySafe(
    readPropSafe(graphRaw, 'unassignedModules', 'report.chunkGraph'),
    'report.chunkGraph.unassignedModules',
  );
  const unassignedModules: UnassignedModuleFinding[] = [];
  for (let i = 0; i < unassignedEntries.length; i += 1) {
    const u: unknown = unassignedEntries[i];
    if (!isPlainObject(u)) {
      throw new Error(`Invalid report.chunkGraph.unassignedModules[${i}] (expected plain object).`);
    }
    const label = `report.chunkGraph.unassignedModules[${i}]`;
    unassignedModules.push({
      id: formatUntrustedValue(readPropSafe(u, 'id', label)),
      chunkName: formatUntrustedValue(readPropSafe(u, 'chunkName', label)),
      fileName: formatUntrustedValue(readPropSafe(u, 'fileName', label)),
      estimatedMinifiedBytes: toSafeNum(readPropSafe(u, 'estimatedMinifiedBytes', label)),
      estimatedMinifiedKb: toSafeNum(readPropSafe(u, 'estimatedMinifiedKb', label), Number.NaN),
    });
  }

  const chunkGraph: AnalyzeChunkGraphAudit = {
    chunkCount: toSafeNum(readPropSafe(graphRaw, 'chunkCount', 'report.chunkGraph')),
    staticEdgeCount: toSafeNum(readPropSafe(graphRaw, 'staticEdgeCount', 'report.chunkGraph')),
    dynamicEdgeCount: toSafeNum(readPropSafe(graphRaw, 'dynamicEdgeCount', 'report.chunkGraph')),
    cycles: snapshotDenseArrayOfStringsForReport(
      readPropSafe(graphRaw, 'cycles', 'report.chunkGraph'),
      'report.chunkGraph.cycles',
    ),
    danglingImports: snapshotDenseArrayOfStringsForReport(
      readPropSafe(graphRaw, 'danglingImports', 'report.chunkGraph'),
      'report.chunkGraph.danglingImports',
    ),
    unassignedModules,
  };

  const budgetsRaw = assertReqPlainObj(rawReport, 'budgets', 'report');
  const budgetsOk = assertReqBool(budgetsRaw, 'ok', 'report.budgets');
  const violationEntries = readDenseArraySafe(
    readPropSafe(budgetsRaw, 'violations', 'report.budgets'),
    'report.budgets.violations',
  );
  const violationMessages: string[] = [];
  for (let i = 0; i < violationEntries.length; i += 1) {
    const v: unknown = violationEntries[i];
    violationMessages.push(
      isPlainObject(v)
        ? formatUntrustedValue(readPropSafe(v, 'message', `report.budgets.violations[${i}]`))
        : formatUntrustedValue(v),
    );
  }

  const gatesRaw = assertReqPlainObj(rawReport, 'gates', 'report');
  const gatesOk = assertReqBool(gatesRaw, 'ok', 'report.gates');
  const checkEntries = readDenseArraySafe(
    readPropSafe(gatesRaw, 'checks', 'report.gates'),
    'report.gates.checks',
  );
  const gateChecks: AnalyzeGateCheck[] = [];
  for (let i = 0; i < checkEntries.length; i += 1) {
    const chk: unknown = checkEntries[i];
    if (!isPlainObject(chk)) {
      throw new Error(`Invalid report.gates.checks[${i}] (expected plain object).`);
    }
    const label = `report.gates.checks[${i}]`;
    const rawId = formatUntrustedValue(readPropSafe(chk, 'id', label));
    const id: AnalyzeGateCheck['id'] =
      rawId === 'budget' || rawId === 'unassigned-modules' || rawId === 'max-module-kb'
        ? rawId
        : 'budget';
    const rawUnit = formatUntrustedValue(readPropSafe(chk, 'unit', label));
    const unit: AnalyzeGateCheck['unit'] =
      rawUnit === 'kB' || rawUnit === 'modules' ? rawUnit : 'violations';
    gateChecks.push({
      id,
      ok: assertReqBool(chk, 'ok', label),
      actual: toSafeNum(readPropSafe(chk, 'actual', label), Number.NaN),
      limit: toSafeNum(readPropSafe(chk, 'limit', label), Number.NaN),
      unit,
      message: formatUntrustedValue(readPropSafe(chk, 'message', label)),
    });
  }
  const gateFailures = snapshotDenseArrayOfStringsForReport(
    readPropSafe(gatesRaw, 'failures', 'report.gates'),
    'report.gates.failures',
  );

  return {
    ok,
    repoRoot,
    metadata,
    buildDurationMs,
    filters,
    totals,
    chunks,
    modules,
    subtrees,
    whyMatches,
    chunkGraph,
    budgets: {
      ok: budgetsOk,
      evaluatedChunkCount: toSafeNum(readPropSafe(budgetsRaw, 'evaluatedChunkCount', 'report.budgets')),
      violationMessages,
    },
    gates: {
      ok: gatesOk,
      checks: gateChecks,
      failures: gateFailures,
    },
  };
}

function formatWhyChainText(chain: readonly AnalyzedWhyHop[]): string {
  const parts: string[] = [];
  for (let i = 0; i < chain.length; i += 1) {
    const hop = chain[i]!;
    if (i === 0) {
      parts.push(hop.id);
    } else if (hop.via === 'dynamic') {
      parts.push(`--[dynamic]--> ${hop.id}`);
    } else {
      parts.push(`-> ${hop.id}`);
    }
  }
  return parts.join(' ');
}

export function formatAnalyzeHumanReport(report: ReleaseAnalyzeReport): string {
  const snap = snapshotAnalyzeReport(report);
  const lines: string[] = [];

  lines.push(
    `Nightcodex Release Bundle Analysis — ${snap.ok ? 'PASS' : 'FAIL'} (${snap.metadata.packageName}@${snap.metadata.packageVersion}, Vite ${snap.metadata.viteVersion}, Phaser ${snap.metadata.phaserVersion}, ${formatDurationMs(snap.buildDurationMs, 2)}, write=false)`,
  );
  lines.push(
    `Totals     : JS=${formatFixed(snap.totals.jsDecimalKb, 2)} kB (gzip9 ${formatFixed(snap.totals.jsGzipDecimalKb, 2)} kB, ${snap.totals.jsChunkCount} chunks, ${snap.totals.moduleCount} modules) | CSS=${formatFixed(snap.totals.cssDecimalKb, 2)} kB (gzip9 ${formatFixed(snap.totals.cssGzipDecimalKb, 2)} kB)`,
  );
  if (snap.filters.chunk !== null) {
    lines.push(
      `Scope      : --chunk=${snap.filters.chunk} (${snap.totals.scopedModuleCount} module(s))`,
    );
  }
  lines.push(
    `Graph      : edges=${snap.chunkGraph.staticEdgeCount} static / ${snap.chunkGraph.dynamicEdgeCount} dynamic | cycles=${snap.chunkGraph.cycles.length} | dangling=${snap.chunkGraph.danglingImports.length} | unassigned=${snap.chunkGraph.unassignedModules.length}`,
  );
  lines.push(
    `Budgets    : ${snap.budgets.ok ? 'PASS' : `FAIL (${snap.budgets.violationMessages.length} violation(s))`}`,
  );

  // JS Chunks table
  lines.push('');
  lines.push('JS Chunks:');
  let chunkWidth = 5;
  for (const c of snap.chunks) {
    if (c.chunkName.length > chunkWidth) {
      chunkWidth = c.chunkName.length;
    }
  }
  const chunkHeader = [
    'Chunk'.padEnd(chunkWidth),
    'Raw (kB)'.padStart(10),
    'Gzip9 (kB)'.padStart(10),
    'Mods'.padStart(5),
    'Headroom'.padStart(11),
    'Budget',
  ].join('  ');
  lines.push(chunkHeader);
  lines.push('-'.repeat(chunkHeader.length));
  for (const c of snap.chunks) {
    const headroomVal = formatSignedHeadroomKb(c.rawHeadroomBytes);
    const headroomStr = headroomVal === 'n/a' ? 'n/a' : `${headroomVal} kB`;
    lines.push(
      [
        c.chunkName.padEnd(chunkWidth),
        formatFixed(c.decimalKb, 2).padStart(10),
        formatFixed(c.gzipDecimalKb, 2).padStart(10),
        String(c.moduleCount).padStart(5),
        headroomStr.padStart(11),
        c.overBudget ? 'OVER' : 'OK',
      ].join('  '),
    );
  }

  // Top Subtrees table
  const topLimit = snap.filters.top;
  const shownSubtrees = snap.subtrees.slice(0, topLimit);
  lines.push('');
  lines.push(`Top Subtrees (showing ${shownSubtrees.length} of ${snap.subtrees.length}):`);
  if (shownSubtrees.length === 0) {
    lines.push('  (none)');
  } else {
    let subWidth = 7;
    for (const s of shownSubtrees) {
      if (s.subtree.length > subWidth) {
        subWidth = s.subtree.length;
      }
    }
    const subHeader = [
      'Subtree'.padEnd(subWidth),
      'Est Min (kB)'.padStart(12),
      'Est Gz9 (kB)'.padStart(12),
      'Mods'.padStart(5),
      'Share'.padStart(7),
      'Chunks',
    ].join('  ');
    lines.push(subHeader);
    lines.push('-'.repeat(subHeader.length));
    for (const s of shownSubtrees) {
      const shareStr = formatFixed(s.shareOfScopePct, 1);
      lines.push(
        [
          s.subtree.padEnd(subWidth),
          formatFixed(s.estimatedMinifiedKb, 2).padStart(12),
          formatFixed(s.estimatedGzipKb, 2).padStart(12),
          String(s.moduleCount).padStart(5),
          (shareStr === 'n/a' ? 'n/a' : `${shareStr}%`).padStart(7),
          s.chunks.join(', '),
        ].join('  '),
      );
    }
  }

  // Top Modules table
  const shownModules = snap.modules.slice(0, topLimit);
  lines.push('');
  lines.push(`Top Modules (showing ${shownModules.length} of ${snap.modules.length}):`);
  if (shownModules.length === 0) {
    lines.push('  (none)');
  } else {
    let modWidth = 6;
    let modChunkWidth = 5;
    for (const m of shownModules) {
      if (m.id.length > modWidth) {
        modWidth = m.id.length;
      }
      if (m.chunkName.length > modChunkWidth) {
        modChunkWidth = m.chunkName.length;
      }
    }
    const modHeader = [
      'Module'.padEnd(modWidth),
      'Chunk'.padEnd(modChunkWidth),
      'Est Min (kB)'.padStart(12),
      'Est Gz9 (kB)'.padStart(12),
      'Chunk %'.padStart(8),
    ].join('  ');
    lines.push(modHeader);
    lines.push('-'.repeat(modHeader.length));
    for (const m of shownModules) {
      const pctStr = formatFixed(m.shareOfChunkPct, 1);
      lines.push(
        [
          m.id.padEnd(modWidth),
          m.chunkName.padEnd(modChunkWidth),
          formatFixed(m.estimatedMinifiedKb, 2).padStart(12),
          formatFixed(m.estimatedGzipKb, 2).padStart(12),
          (pctStr === 'n/a' ? 'n/a' : `${pctStr}%`).padStart(8),
        ].join('  '),
      );
    }
  }

  // --why results
  if (snap.filters.why !== null) {
    const shownWhy = snap.whyMatches.slice(0, MAX_DISPLAY_WHY_MATCHES);
    lines.push('');
    lines.push(
      `Importer Chains (--why="${snap.filters.why}", showing ${shownWhy.length} of ${snap.whyMatches.length}):`,
    );
    if (shownWhy.length === 0) {
      lines.push('  (no matching modules)');
    } else {
      for (const match of shownWhy) {
        const reachNote = match.reachableFromEntry ? '' : ' [unreachable-from-entry]';
        lines.push(
          `  - ${match.id} [${match.chunkName}, ${formatFixed(match.estimatedMinifiedKb, 2)} kB]${reachNote}`,
        );
        lines.push(`    ${formatWhyChainText(match.chain)}`);
      }
      if (snap.whyMatches.length > MAX_DISPLAY_WHY_MATCHES) {
        lines.push(`  ... (+${snap.whyMatches.length - MAX_DISPLAY_WHY_MATCHES} more in --json)`);
      }
    }
  }

  if (snap.chunkGraph.cycles.length > 0) {
    lines.push('');
    lines.push(`Chunk Graph Cycles (${snap.chunkGraph.cycles.length}):`);
    for (const cycle of snap.chunkGraph.cycles) {
      lines.push(`  - ${cycle}`);
    }
  }

  if (snap.chunkGraph.danglingImports.length > 0) {
    lines.push('');
    lines.push(`Dangling Chunk Imports (${snap.chunkGraph.danglingImports.length}):`);
    for (const dangling of snap.chunkGraph.danglingImports.slice(0, 20)) {
      lines.push(`  - ${dangling}`);
    }
    if (snap.chunkGraph.danglingImports.length > 20) {
      lines.push(`  ... (+${snap.chunkGraph.danglingImports.length - 20} more)`);
    }
  }

  if (snap.chunkGraph.unassignedModules.length > 0) {
    lines.push('');
    lines.push(`Unassigned src/** Modules (${snap.chunkGraph.unassignedModules.length}):`);
    for (const u of snap.chunkGraph.unassignedModules.slice(0, 20)) {
      lines.push(`  - ${u.id} [${u.chunkName}] (${formatFixed(u.estimatedMinifiedKb, 2)} kB)`);
    }
    if (snap.chunkGraph.unassignedModules.length > 20) {
      lines.push(`  ... (+${snap.chunkGraph.unassignedModules.length - 20} more)`);
    }
  }

  if (snap.budgets.violationMessages.length > 0) {
    lines.push('');
    lines.push(`Budget Violations (${snap.budgets.violationMessages.length}):`);
    for (const v of snap.budgets.violationMessages.slice(0, 20)) {
      lines.push(`  - ${v}`);
    }
    if (snap.budgets.violationMessages.length > 20) {
      lines.push(`  ... (+${snap.budgets.violationMessages.length - 20} more)`);
    }
  }

  if (snap.gates.checks.length > 0) {
    lines.push('');
    lines.push(`Gates (${snap.gates.ok ? 'PASS' : 'FAIL'}):`);
    for (const g of snap.gates.checks) {
      lines.push(`  [${g.ok ? 'PASS' : 'FAIL'}] ${g.id}: ${g.message}`);
    }
  }

  return lines.join('\n');
}

export function formatAnalyzeMarkdownReport(
  report: ReleaseAnalyzeReport,
  options?: FormatAnalyzeMarkdownOptions,
): string {
  const snap = snapshotAnalyzeReport(report);
  let topOverride: number | null = null;
  let includePaths = false;

  if (options !== undefined) {
    const rawOptions: unknown = options;
    if (!isPlainObject(rawOptions)) {
      throw new Error(
        `Invalid formatAnalyzeMarkdownReport options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
      );
    }
    const rawTop = readPropSafe(rawOptions, 'top', 'formatAnalyzeMarkdownReport options');
    const rawIncludePaths = readPropSafe(
      rawOptions,
      'includePaths',
      'formatAnalyzeMarkdownReport options',
    );
    if (rawTop !== undefined) {
      topOverride = validateTopValue(rawTop, 'top');
    }
    if (rawIncludePaths !== undefined) {
      if (typeof rawIncludePaths !== 'boolean') {
        throw new Error(
          `Invalid includePaths "${formatUntrustedValue(rawIncludePaths)}" (expected boolean).`,
        );
      }
      includePaths = rawIncludePaths;
    }
  }

  const effectiveTop = topOverride ?? snap.filters.top;
  const cleanText: (value: string) => string = includePaths
    ? (value: string): string => value
    : createAnalyzeHostPathRedactor(snap.repoRoot);

  const lines: string[] = [];
  const statusTag = snap.ok ? 'PASS' : 'FAIL';
  lines.push(`# Nightcodex Release Bundle Analysis — ${statusTag}`);
  lines.push('');
  lines.push(
    `- **Status**: \`${statusTag}\` (${sanitizeMdCodeSpan(`${cleanText(snap.metadata.packageName)}@${cleanText(snap.metadata.packageVersion)}`)}, Vite ${sanitizeMdCodeSpan(cleanText(snap.metadata.viteVersion))}, Phaser ${sanitizeMdCodeSpan(cleanText(snap.metadata.phaserVersion))}, ${formatDurationMs(snap.buildDurationMs, 2)}, in-memory \`write: false\`)`,
  );
  lines.push(
    `- **Totals**: JS \`${formatFixed(snap.totals.jsDecimalKb, 2)} kB\` (gzip9 \`${formatFixed(snap.totals.jsGzipDecimalKb, 2)} kB\`, \`${snap.totals.jsChunkCount}\` chunks, \`${snap.totals.moduleCount}\` modules) | CSS \`${formatFixed(snap.totals.cssDecimalKb, 2)} kB\` (gzip9 \`${formatFixed(snap.totals.cssGzipDecimalKb, 2)} kB\`)`,
  );
  if (snap.filters.chunk !== null) {
    lines.push(
      `- **Chunk Scope**: ${sanitizeMdCodeSpan(cleanText(snap.filters.chunk))} (\`${snap.totals.scopedModuleCount}\` module(s))`,
    );
  }
  if (includePaths && snap.repoRoot !== null) {
    lines.push(`- **Repo Root**: ${sanitizeMdCodeSpan(snap.repoRoot)}`);
  }
  lines.push(
    `- **Chunk Graph**: \`${snap.chunkGraph.staticEdgeCount}\` static / \`${snap.chunkGraph.dynamicEdgeCount}\` dynamic edge(s), cycles=\`${snap.chunkGraph.cycles.length}\`, dangling=\`${snap.chunkGraph.danglingImports.length}\`, unassigned=\`${snap.chunkGraph.unassignedModules.length}\``,
  );
  lines.push(
    `- **Budgets**: \`${snap.budgets.ok ? 'PASS' : 'FAIL'}\` (${snap.budgets.evaluatedChunkCount} JS chunk(s), ${snap.budgets.violationMessages.length} violation(s))`,
  );

  lines.push('');
  lines.push('## JS Chunks');
  lines.push('');
  if (snap.chunks.length === 0) {
    lines.push('_No JS chunks emitted._');
  } else {
    lines.push('| Chunk | Raw (kB) | Gzip9 (kB) | Modules | Raw Headroom (kB) | Budget |');
    lines.push('| --- | ---: | ---: | ---: | ---: | --- |');
    for (const c of snap.chunks) {
      const headroomStr = formatSignedHeadroomKb(c.rawHeadroomBytes);
      lines.push(
        `| ${sanitizeMdTableCodeCell(cleanText(c.chunkName))} | ${formatFixed(c.decimalKb, 2)} | ${formatFixed(c.gzipDecimalKb, 2)} | ${c.moduleCount} | ${headroomStr} | \`${c.overBudget ? 'OVER' : 'OK'}\` |`,
      );
    }
  }

  const shownSubtrees = snap.subtrees.slice(0, effectiveTop);
  lines.push('');
  lines.push(`## Top Subtrees (${shownSubtrees.length} / ${snap.subtrees.length})`);
  lines.push('');
  if (shownSubtrees.length === 0) {
    lines.push('_No subtrees in scope._');
  } else {
    lines.push('| Subtree | Est Min (kB) | Est Gzip9 (kB) | Modules | Share | Chunks |');
    lines.push('| --- | ---: | ---: | ---: | ---: | --- |');
    for (const s of shownSubtrees) {
      const shareStr = formatFixed(s.shareOfScopePct, 1);
      lines.push(
        `| ${sanitizeMdTableCodeCell(cleanText(s.subtree))} | ${formatFixed(s.estimatedMinifiedKb, 2)} | ${formatFixed(s.estimatedGzipKb, 2)} | ${s.moduleCount} | ${shareStr === 'n/a' ? 'n/a' : `${shareStr}%`} | ${sanitizeMdTableCell(cleanText(s.chunks.join(', ')))} |`,
      );
    }
  }

  const shownModules = snap.modules.slice(0, effectiveTop);
  lines.push('');
  lines.push(`## Top Modules (${shownModules.length} / ${snap.modules.length})`);
  lines.push('');
  if (shownModules.length === 0) {
    lines.push('_No modules in scope._');
  } else {
    lines.push('| Module | Chunk | Est Min (kB) | Est Gzip9 (kB) | Chunk Share |');
    lines.push('| --- | --- | ---: | ---: | ---: |');
    for (const m of shownModules) {
      const pctStr = formatFixed(m.shareOfChunkPct, 1);
      lines.push(
        `| ${sanitizeMdTableCodeCell(cleanText(m.id))} | ${sanitizeMdTableCodeCell(cleanText(m.chunkName))} | ${formatFixed(m.estimatedMinifiedKb, 2)} | ${formatFixed(m.estimatedGzipKb, 2)} | ${pctStr === 'n/a' ? 'n/a' : `${pctStr}%`} |`,
      );
    }
  }

  if (snap.filters.why !== null) {
    const shownWhy = snap.whyMatches.slice(0, MAX_DISPLAY_WHY_MATCHES);
    lines.push('');
    lines.push(
      `## Importer Chains (${sanitizeMdCodeSpan(cleanText(snap.filters.why))}, ${shownWhy.length} / ${snap.whyMatches.length})`,
    );
    lines.push('');
    if (shownWhy.length === 0) {
      lines.push('_No matching modules._');
    } else {
      for (const match of shownWhy) {
        const chainClean = sanitizeMdPlainText(cleanText(formatWhyChainText(match.chain)));
        const chainRendered = chainClean.length > 0 ? chainClean : 'n/a';
        const reachNote = match.reachableFromEntry ? '' : ' (unreachable from entry)';
        lines.push(
          `- ${sanitizeMdCodeSpan(cleanText(match.id))} (${sanitizeMdCodeSpan(cleanText(match.chunkName))}, \`${formatFixed(match.estimatedMinifiedKb, 2)} kB\`)${reachNote}: ${chainRendered}`,
        );
      }
      if (snap.whyMatches.length > MAX_DISPLAY_WHY_MATCHES) {
        lines.push(
          `- _... (+${snap.whyMatches.length - MAX_DISPLAY_WHY_MATCHES} more matches available in JSON output)_`,
        );
      }
    }
  }

  if (
    snap.chunkGraph.cycles.length > 0 ||
    snap.chunkGraph.danglingImports.length > 0 ||
    snap.chunkGraph.unassignedModules.length > 0 ||
    snap.budgets.violationMessages.length > 0
  ) {
    lines.push('');
    lines.push('## Chunk Placement & Graph Audit');
    lines.push('');
    for (const cycle of snap.chunkGraph.cycles) {
      const cycleClean = sanitizeMdPlainText(cleanText(cycle));
      lines.push(`- **Cycle**: ${cycleClean.length > 0 ? cycleClean : 'n/a'}`);
    }
    for (const dangling of snap.chunkGraph.danglingImports.slice(0, 20)) {
      const danglingClean = sanitizeMdPlainText(cleanText(dangling));
      lines.push(`- **Dangling Import**: ${danglingClean.length > 0 ? danglingClean : 'n/a'}`);
    }
    if (snap.chunkGraph.danglingImports.length > 20) {
      lines.push(
        `- _... (+${snap.chunkGraph.danglingImports.length - 20} more dangling imports)_`,
      );
    }
    for (const u of snap.chunkGraph.unassignedModules.slice(0, 20)) {
      lines.push(
        `- **Unassigned**: ${sanitizeMdCodeSpan(cleanText(u.id))} in ${sanitizeMdCodeSpan(cleanText(u.chunkName))} (\`${formatFixed(u.estimatedMinifiedKb, 2)} kB\`)`,
      );
    }
    if (snap.chunkGraph.unassignedModules.length > 20) {
      lines.push(`- _... (+${snap.chunkGraph.unassignedModules.length - 20} more unassigned modules)_`);
    }
    for (const v of snap.budgets.violationMessages.slice(0, 20)) {
      const vClean = sanitizeMdPlainText(cleanText(v));
      lines.push(`- **Budget Violation**: ${vClean.length > 0 ? vClean : 'n/a'}`);
    }
    if (snap.budgets.violationMessages.length > 20) {
      lines.push(
        `- _... (+${snap.budgets.violationMessages.length - 20} more budget violations)_`,
      );
    }
  }

  if (snap.gates.checks.length > 0) {
    const formatGateKbCell = (
      val: number,
      otherVal: number,
      ok: boolean,
      isLimit: boolean,
    ): string => {
      if (!Number.isFinite(val)) {
        return 'n/a';
      }
      const norm = normalizeZero(val);
      if (norm === 0) {
        return '0.00 kB';
      }
      if (Math.abs(norm) < 0.01) {
        return `${String(norm)} kB`;
      }
      const fitsTwo = Number(norm.toFixed(2)) === norm;
      if (isLimit) {
        return `${fitsTwo ? formatFiniteFixedNoNegZero(norm, 2) : String(norm)} kB`;
      }
      const otherFitsTwo = Number.isFinite(otherVal) && Number(otherVal.toFixed(2)) === otherVal;
      const roundedTwo = Number(norm.toFixed(2));
      if (
        !fitsTwo &&
        (!otherFitsTwo ||
          (Number.isFinite(otherVal) &&
            ((ok && roundedTwo > otherVal) ||
              (!ok && (roundedTwo <= otherVal || norm - otherVal < 0.01)))))
      ) {
        const roundedThree = Number(norm.toFixed(3));
        if (
          Number.isFinite(otherVal) &&
          ((!ok && roundedThree <= otherVal) || (ok && roundedThree > otherVal))
        ) {
          return `${String(norm)} kB`;
        }
        return `${formatFiniteFixedNoNegZero(norm, 3)} kB`;
      }
      return `${formatFiniteFixedNoNegZero(norm, 2)} kB`;
    };
    lines.push('');
    lines.push('## Gates');
    lines.push('');
    lines.push('| Gate | Status | Actual | Limit | Message |');
    lines.push('| --- | --- | ---: | ---: | --- |');
    for (const g of snap.gates.checks) {
      const actualStr =
        g.unit === 'kB'
          ? formatGateKbCell(g.actual, g.limit, g.ok, false)
          : Number.isFinite(g.actual)
            ? String(g.actual)
            : 'n/a';
      const limitStr =
        g.unit === 'kB'
          ? formatGateKbCell(g.limit, g.actual, g.ok, true)
          : Number.isFinite(g.limit)
            ? String(g.limit)
            : 'n/a';
      lines.push(
        `| ${sanitizeMdTableCodeCell(cleanText(g.id))} | \`${g.ok ? 'PASS' : 'FAIL'}\` | ${actualStr} | ${limitStr} | ${sanitizeMdTableCell(cleanText(g.message))} |`,
      );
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
    const cliOptions = parseAnalyzeCliArgs(rawArgs);
    if (cliOptions.help) {
      process.stdout.write(`${formatAnalyzeUsage()}\n`);
      return;
    }

    const report = await analyzeReleaseBundle({
      repoRoot: REPO_ROOT,
      chunk: cliOptions.chunk,
      top: cliOptions.top,
      why: cliOptions.why,
      failOnBudget: cliOptions.failOnBudget,
      failOnUnassigned: cliOptions.failOnUnassigned,
      maxModuleKb: cliOptions.maxModuleKb,
      signal: abortController.signal,
    });

    if (cliOptions.format === 'json') {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else if (cliOptions.format === 'markdown') {
      process.stdout.write(formatAnalyzeMarkdownReport(report));
    } else {
      process.stdout.write(`${formatAnalyzeHumanReport(report)}\n`);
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
