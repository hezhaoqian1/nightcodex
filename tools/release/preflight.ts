import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MAX_ARTIFACT_READ_BYTES,
  assertOptionalAbortSignal,
  assertSafeOutDir,
  compareAscii,
  findForbiddenSymlinkAncestor,
  formatFiniteFixedNoNegZero,
  formatUnknownError as formatSafeUnknownError,
  formatUntrustedValue,
  isPlainObject,
  isSafeArray,
  readRegularFileSafeBounded,
  safeReadDenseArray,
  safeReadProp,
  validateCliArgv,
  runReleaseBuild,
  scanArtifactExternalUrls,
  validateWindowsPathSegments,
  wantsJsonFlagFromRawArgs,
  type ReleaseBuildReport,
} from './build';

const THIS_FILE = fileURLToPath(import.meta.url);
const THIS_DIR = path.dirname(THIS_FILE);
export const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');

const TOOL_REQUIRE = createRequire(import.meta.url);

interface OxcComment {
  readonly value?: unknown;
}

interface OxcParseError {
  readonly message?: unknown;
}

interface OxcParseResult {
  readonly program?: unknown;
  readonly comments?: readonly OxcComment[];
  readonly errors?: readonly OxcParseError[];
}

interface RolldownExperimentalModule {
  readonly parseSync: (filename: string, sourceText: string) => OxcParseResult;
}

let cachedParseSync: ((filename: string, sourceText: string) => OxcParseResult) | null = null;

function getOxcParseSync(): (filename: string, sourceText: string) => OxcParseResult {
  if (cachedParseSync === null) {
    const mod = TOOL_REQUIRE('rolldown/experimental') as Partial<RolldownExperimentalModule>;
    if (typeof mod.parseSync !== 'function') {
      throw new Error('rolldown/experimental does not export parseSync.');
    }
    cachedParseSync = mod.parseSync;
  }
  return cachedParseSync;
}

export type PreflightMode = 'fast' | 'full';

export interface PreflightCliOptions {
  readonly mode: PreflightMode;
  readonly outDir: string;
  readonly testWorkers: number;
  readonly json: boolean;
  readonly help: boolean;
}

export interface PreflightStepResult {
  readonly id: string;
  readonly label: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly summary: string;
  readonly errors: readonly string[];
}

export interface StaticAuditResult {
  readonly ok: boolean;
  readonly scannedFiles: number;
  readonly violations: readonly string[];
}

export interface DistUrlAuditResult extends StaticAuditResult {
  readonly allowlistedCount: number;
}

export interface ReleasePreflightReport {
  readonly ok: boolean;
  readonly mode: PreflightMode;
  readonly repoRoot: string;
  readonly outDir: string;
  readonly wallDurationMs: number;
  readonly steps: readonly PreflightStepResult[];
  readonly buildSummary: {
    readonly ok: boolean;
    readonly reproducible: boolean | null;
    readonly budgetsOk: boolean | null;
    readonly aggregateSha256: string | null;
    readonly manifestSha256: string | null;
  } | null;
  readonly failureReasons: readonly string[];
}

export interface RunReleasePreflightOptions {
  readonly mode: PreflightMode;
  readonly outDir?: string;
  readonly repoRoot?: string;
  readonly testWorkers?: number;
  readonly signal?: AbortSignal;
}

const FAST_TEST_FILES: readonly string[] = [
  'tests/release-config-stability.test.ts',
  'tests/release-build.test.ts',
  'tests/release-preview-smoke.test.ts',
  'tests/release-preflight.test.ts',
  'tests/release-pack.test.ts',
  'tests/release-diff.test.ts',
  'tests/release-cut.test.ts',
  'tests/release-verify-receipt.test.ts',
  'tests/release-bundle.test.ts',
  'tests/release-doctor.test.ts',
  'tests/release-inspect.test.ts',
  'tests/release-analyze.test.ts',
  'tests/sim-core.test.ts',
];

const REPO_CODE_EXTENSIONS: ReadonlySet<string> = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);
const REPO_SRC_ORIGINALITY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.json',
  '.svg',
]);
const REPO_DOC_EXTENSIONS: ReadonlySet<string> = new Set(['.md']);
const REPO_TOOL_EXTENSIONS: ReadonlySet<string> = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.md',
]);
const REPO_ROOT_SCAN_FILES: readonly string[] = [
  'index.html',
  'package.json',
  'vite.config.ts',
  'vitest.config.ts',
];
const DIST_TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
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

const ALLOWED_SIM_SUBPATHS: ReadonlySet<string> = new Set(['index', 'index.ts', 'index.js']);

const MAX_CAPTURED_OUTPUT_CHARS = 65_536;
const MAX_STEP_TIMEOUT_MS = 2_147_483_647; // Node.js 32-bit signed setTimeout ceiling (2^31 - 1)

function decodeCharCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

// Constructed strictly from Unicode code points so tools/release/preflight.ts itself
// complies 100% with tests/sim-core.test.ts originality redline scanning.
const FORBIDDEN_ORIGINALITY_PATTERNS: readonly { readonly id: string; readonly regex: RegExp }[] = [
  { id: 'orig-1', regex: new RegExp(decodeCharCodes([112, 111, 107, 101, 109, 111, 110]), 'i') },
  { id: 'orig-2', regex: new RegExp(decodeCharCodes([112, 111, 107, 233, 109, 111, 110]), 'i') },
  { id: 'orig-3', regex: new RegExp(`\\b${decodeCharCodes([112, 111, 107, 101])}`, 'i') },
  {
    id: 'orig-4',
    regex: new RegExp(
      decodeCharCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      'i',
    ),
  },
  { id: 'orig-5', regex: new RegExp(decodeCharCodes([31934, 28789, 29699])) },
  { id: 'orig-6', regex: new RegExp(decodeCharCodes([22823, 24072, 29699])) },
  { id: 'orig-7', regex: new RegExp(decodeCharCodes([23453, 21487, 26790])) },
  { id: 'orig-8', regex: new RegExp(decodeCharCodes([21475, 34955, 22934, 24618])) },
];

// Dynamically constructed so preflight.ts never self-triggers in comments/strings.
const BANNED_DIRECTIVE_PATTERNS: readonly { readonly label: string; readonly regex: RegExp }[] = [
  { label: `@ts-${'ignore'}`, regex: new RegExp(`@ts-${'ignore'}\\b`) },
  { label: `@ts-${'expect-error'}`, regex: new RegExp(`@ts-${'expect-error'}\\b`) },
  { label: `@ts-${'nocheck'}`, regex: new RegExp(`@ts-${'nocheck'}\\b`) },
  { label: `eslint-${'disable'}`, regex: new RegExp(`eslint-${'disable'}\\b`) },
];

const DEEP_SIM_SUBPATH_RE = /(?:^|\/)sim\/(.+)$/i;
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

function roundMs(ms: number): number {
  return Math.round(ms * 100) / 100;
}

function toPosixRelative(baseDir: string, targetPath: string): string {
  return path.relative(baseDir, targetPath).split(path.sep).join('/');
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

function parseTestWorkersValue(raw: string): number {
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

function resolveSafePreflightRepoRoot(rawRepoRoot: unknown): string {
  if (
    typeof rawRepoRoot !== 'string' ||
    rawRepoRoot.trim().length === 0 ||
    /[\x00-\x1f\x7f]/.test(rawRepoRoot)
  ) {
    throw new Error(
      `Invalid repoRoot "${formatUntrustedValue(rawRepoRoot)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  const rawWinErr = validateWindowsPathSegments(rawRepoRoot, rawRepoRoot, 'repoRoot');
  if (rawWinErr !== null) {
    throw new Error(rawWinErr);
  }
  const resolved = path.resolve(rawRepoRoot);
  const resolvedWinErr = validateWindowsPathSegments(resolved, rawRepoRoot, 'repoRoot');
  if (resolvedWinErr !== null) {
    throw new Error(resolvedWinErr);
  }
  if (pathsEqual(path.parse(resolved).root, resolved)) {
    throw new Error(
      `Refusing unsafe repoRoot "${resolved}": cannot use a filesystem root as repository root.`,
    );
  }
  return resolved;
}

function assertSafePreflightOutDirSegments(rawOrResolved: string, displayLabel: string): void {
  const winErr = validateWindowsPathSegments(rawOrResolved, displayLabel, '--out-dir');
  if (winErr !== null) {
    throw new Error(winErr);
  }
}

export function parsePreflightCliArgs(
  argv: readonly string[],
  repoRoot: string = REPO_ROOT,
): PreflightCliOptions {
  const validatedArgv = validateCliArgv(argv);
  const resolvedRepoRoot = resolveSafePreflightRepoRoot(repoRoot);
  let mode: PreflightMode = 'full';
  let sawFast = false;
  let sawFull = false;
  let outDir = path.join(resolvedRepoRoot, 'dist');
  let testWorkers = 2;
  let json = false;
  let help = false;

  for (let i = 0; i < validatedArgv.length; i += 1) {
    const arg = validatedArgv[i]!;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--fast') {
      sawFast = true;
      mode = 'fast';
    } else if (arg === '--full') {
      sawFull = true;
      mode = 'full';
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--test-workers') {
      const next = validatedArgv[i + 1];
      if (next === undefined || next.trim().length === 0) {
        throw new Error('Option --test-workers requires an integer value (1 or 2).');
      }
      testWorkers = parseTestWorkersValue(next);
      i += 1;
    } else if (arg.startsWith('--test-workers=')) {
      testWorkers = parseTestWorkersValue(arg.slice('--test-workers='.length));
    } else if (arg === '--out-dir') {
      const next = validatedArgv[i + 1];
      if (
        next === undefined ||
        next.trim().length === 0 ||
        next.trimStart().startsWith('-') ||
        /[\x00-\x1f\x7f]/.test(next)
      ) {
        throw new Error('Option --out-dir requires a non-empty directory path.');
      }
      assertSafePreflightOutDirSegments(next, next);
      const resolvedOut = path.resolve(process.cwd(), next);
      assertSafePreflightOutDirSegments(resolvedOut, next);
      outDir = resolvedOut;
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length);
      if (
        value.trim().length === 0 ||
        value.trimStart().startsWith('-') ||
        /[\x00-\x1f\x7f]/.test(value)
      ) {
        throw new Error('Option --out-dir requires a non-empty directory path.');
      }
      assertSafePreflightOutDirSegments(value, value);
      const resolvedOut = path.resolve(process.cwd(), value);
      assertSafePreflightOutDirSegments(resolvedOut, value);
      outDir = resolvedOut;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${arg}`);
    } else {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
  }

  if (sawFast && sawFull) {
    throw new Error('Options --fast and --full are mutually exclusive.');
  }

  return {
    mode,
    outDir,
    testWorkers,
    json,
    help,
  };
}

interface WalkOptions {
  readonly allowedExtensions: ReadonlySet<string>;
  readonly rejectSymlinks: boolean;
  readonly skipDirNames?: ReadonlySet<string>;
  readonly excludeSubtree?: string;
}

function collectFilesDeterministic(
  rootDir: string,
  options: WalkOptions,
  outFiles: string[],
  errors: string[],
): void {
  const resolvedRoot = path.resolve(rootDir);
  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(resolvedRoot);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return;
    }
    const msg = formatUnknownError(err);
    errors.push(`Failed to inspect directory "${resolvedRoot}": ${msg}`);
    return;
  }

  if (rootStat.isSymbolicLink()) {
    if (options.rejectSymlinks) {
      errors.push(`Symlink directory is forbidden: "${resolvedRoot}".`);
    }
    return;
  }
  if (!rootStat.isDirectory()) {
    return;
  }

  const visitedRealDirs = new Set<string>([normalizePathForCompare(safeRealpath(resolvedRoot))]);
  const excludeNorm =
    options.excludeSubtree !== undefined ? normalizePathForCompare(options.excludeSubtree) : null;

  const walk = (dirPath: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (err: unknown) {
      const msg = formatUnknownError(err);
      errors.push(`Failed to read directory "${dirPath}": ${msg}`);
      return;
    }
    entries.sort((a, b) => compareAscii(a.name, b.name));

    for (const entry of entries) {
      const absPath = path.join(dirPath, entry.name);
      if (excludeNorm !== null) {
        const absNorm = normalizePathForCompare(absPath);
        if (absNorm === excludeNorm) {
          continue;
        }
      }

      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(absPath);
      } catch (err: unknown) {
        const msg = formatUnknownError(err);
        errors.push(`Failed to inspect "${absPath}": ${msg}`);
        continue;
      }

      if (stat.isSymbolicLink()) {
        if (options.rejectSymlinks) {
          errors.push(`Symlink is forbidden inside build output: "${toPosixRelative(resolvedRoot, absPath)}".`);
        }
        continue;
      }

      if (stat.isDirectory()) {
        if (options.skipDirNames?.has(entry.name)) {
          continue;
        }
        const realDir = normalizePathForCompare(safeRealpath(absPath));
        if (visitedRealDirs.has(realDir)) {
          continue;
        }
        visitedRealDirs.add(realDir);
        walk(absPath);
        continue;
      }

      if (stat.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (options.allowedExtensions.has(ext)) {
          outFiles.push(absPath);
        }
      }
    }
  };

  walk(resolvedRoot);
}

function extractStaticStringFromAstNode(node: unknown): string | null {
  if (!isRecord(node)) {
    return null;
  }
  const nodeType = node['type'];
  if (nodeType === 'Literal' && typeof node['value'] === 'string') {
    return node['value'];
  }
  if (nodeType === 'TSLiteralType') {
    return extractStaticStringFromAstNode(node['literal']);
  }
  if (nodeType === 'TemplateLiteral') {
    const expressions = node['expressions'];
    const quasis = node['quasis'];
    if (
      isSafeArray(expressions) &&
      expressions.length === 0 &&
      isSafeArray(quasis) &&
      quasis.length === 1 &&
      isRecord(quasis[0]) &&
      isRecord(quasis[0]['value'])
    ) {
      const cooked = quasis[0]['value']['cooked'];
      const raw = quasis[0]['value']['raw'];
      if (typeof cooked === 'string') {
        return cooked;
      }
      if (typeof raw === 'string') {
        return raw;
      }
    }
  }
  return null;
}

function walkAstIterative(
  root: unknown,
  visitor: (node: Readonly<Record<string, unknown>>, nodeType: string) => void,
): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!isRecord(current)) {
      continue;
    }
    const nodeType = current['type'];
    if (typeof nodeType === 'string') {
      visitor(current, nodeType);
    }
    const keys = Object.keys(current);
    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const val = current[keys[i]!];
      if (isSafeArray(val)) {
        for (let j = val.length - 1; j >= 0; j -= 1) {
          if (isRecord(val[j])) {
            stack.push(val[j]);
          }
        }
      } else if (isRecord(val)) {
        stack.push(val);
      }
    }
  }
}

function validateAuditDirPath(
  raw: unknown,
  label: string,
): { readonly ok: true; readonly resolved: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0 || /[\x00-\x1f\x7f]/.test(raw)) {
    return {
      ok: false,
      error: `Invalid ${label} "${formatUntrustedValue(raw)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    };
  }
  const rawWinErr = validateWindowsPathSegments(raw, raw, label);
  if (rawWinErr !== null) {
    return { ok: false, error: rawWinErr };
  }
  const resolved = path.resolve(raw);
  const resolvedWinErr = validateWindowsPathSegments(resolved, raw, label);
  if (resolvedWinErr !== null) {
    return { ok: false, error: resolvedWinErr };
  }
  return { ok: true, resolved };
}

function readStrictUtf8File(
  filePath: string,
  displayRel: string,
  violations: string[],
): string | null {
  const readRes = readRegularFileSafeBounded({
    filePath,
    maxBytes: DEFAULT_MAX_ARTIFACT_READ_BYTES,
    minBytes: 0,
    label: displayRel,
  });
  if (!readRes.ok) {
    violations.push(`${displayRel}: failed to read file (${readRes.error}).`);
    return null;
  }
  try {
    return STRICT_UTF8_DECODER.decode(readRes.buffer);
  } catch (decodeErr: unknown) {
    violations.push(`${displayRel}: file is not valid UTF-8 (${formatUnknownError(decodeErr)}).`);
    return null;
  }
}

export function auditOriginalityRedline(
  repoRoot: string = REPO_ROOT,
  distDir?: string,
): StaticAuditResult {
  const rootCheck = validateAuditDirPath(repoRoot, 'repoRoot');
  if (!rootCheck.ok) {
    return {
      ok: false,
      scannedFiles: 0,
      violations: [rootCheck.error],
    };
  }
  let resolvedDist: string | null = null;
  if (distDir !== undefined) {
    const distCheck = validateAuditDirPath(distDir, 'distDir');
    if (!distCheck.ok) {
      return {
        ok: false,
        scannedFiles: 0,
        violations: [distCheck.error],
      };
    }
    resolvedDist = distCheck.resolved;
  }
  const resolvedRoot = rootCheck.resolved;
  const violations: string[] = [];
  const skipDirs = new Set(['node_modules', '.git']);

  const repoFiles: string[] = [];
  collectFilesDeterministic(
    path.join(resolvedRoot, 'src'),
    {
      allowedExtensions: REPO_SRC_ORIGINALITY_EXTENSIONS,
      rejectSymlinks: false,
      skipDirNames: skipDirs,
    },
    repoFiles,
    violations,
  );
  collectFilesDeterministic(
    path.join(resolvedRoot, 'docs'),
    { allowedExtensions: REPO_DOC_EXTENSIONS, rejectSymlinks: false, skipDirNames: skipDirs },
    repoFiles,
    violations,
  );
  collectFilesDeterministic(
    path.join(resolvedRoot, 'tools'),
    { allowedExtensions: REPO_TOOL_EXTENSIONS, rejectSymlinks: false, skipDirNames: skipDirs },
    repoFiles,
    violations,
  );
  collectFilesDeterministic(
    path.join(resolvedRoot, 'tests'),
    { allowedExtensions: REPO_CODE_EXTENSIONS, rejectSymlinks: false, skipDirNames: skipDirs },
    repoFiles,
    violations,
  );

  for (const rootFileName of REPO_ROOT_SCAN_FILES) {
    const rootFilePath = path.join(resolvedRoot, rootFileName);
    try {
      const stat = fs.lstatSync(rootFilePath);
      if (stat.isFile()) {
        repoFiles.push(rootFilePath);
      }
    } catch {
      // Optional in minimal synthetic fixtures.
    }
  }

  const distFiles: string[] = [];
  if (resolvedDist !== null) {
    const distAncestorCheck = findForbiddenSymlinkAncestor(resolvedDist);
    if (distAncestorCheck.kind === 'symlink') {
      violations.push(
        `dist directory "${resolvedDist}" traverses forbidden symlink ancestor "${distAncestorCheck.ancestor}".`,
      );
    } else if (distAncestorCheck.kind === 'error') {
      violations.push(
        `Failed to inspect dist ancestor "${distAncestorCheck.ancestor}": ${distAncestorCheck.message}`,
      );
    } else {
      let distStat: fs.Stats | null = null;
      try {
        distStat = fs.lstatSync(resolvedDist);
      } catch {
        distStat = null;
      }
      if (distStat === null || distStat.isSymbolicLink() || !distStat.isDirectory()) {
        violations.push(`dist directory is missing or invalid for originality scan: "${resolvedDist}".`);
      } else {
        collectFilesDeterministic(
          resolvedDist,
          { allowedExtensions: DIST_TEXT_EXTENSIONS, rejectSymlinks: true },
          distFiles,
          violations,
        );
        if (distFiles.length === 0) {
          violations.push(`dist directory "${resolvedDist}" contains 0 scannable text artifacts.`);
        }
      }
    }
  }

  const scanFile = (absPath: string, displayRel: string): void => {
    const content = readStrictUtf8File(absPath, displayRel, violations);
    if (content === null) {
      return;
    }
    for (const pattern of FORBIDDEN_ORIGINALITY_PATTERNS) {
      if (pattern.regex.test(content)) {
        violations.push(`${displayRel}: matched forbidden originality rule [${pattern.id}].`);
      }
    }
  };

  for (const f of repoFiles) {
    scanFile(f, toPosixRelative(resolvedRoot, f));
  }
  if (resolvedDist !== null) {
    for (const f of distFiles) {
      scanFile(f, `dist/${toPosixRelative(resolvedDist, f)}`);
    }
  }

  const scannedFiles = repoFiles.length + distFiles.length;
  if (repoFiles.length === 0) {
    violations.push(`Originality audit found 0 source files under "${resolvedRoot}".`);
  }

  violations.sort(compareAscii);
  return {
    ok: violations.length === 0,
    scannedFiles,
    violations,
  };
}

export function auditSimImportPurity(repoRoot: string = REPO_ROOT): StaticAuditResult {
  const rootCheck = validateAuditDirPath(repoRoot, 'repoRoot');
  if (!rootCheck.ok) {
    return {
      ok: false,
      scannedFiles: 0,
      violations: [rootCheck.error],
    };
  }
  const resolvedRoot = rootCheck.resolved;
  const srcDir = path.join(resolvedRoot, 'src');
  const simDir = path.join(srcDir, 'sim');
  const toolsDir = path.join(resolvedRoot, 'tools');
  const skipDirs = new Set(['node_modules', '.git']);

  const violations: string[] = [];
  const files: string[] = [];

  collectFilesDeterministic(
    srcDir,
    {
      allowedExtensions: REPO_CODE_EXTENSIONS,
      rejectSymlinks: false,
      skipDirNames: skipDirs,
      excludeSubtree: simDir,
    },
    files,
    violations,
  );
  collectFilesDeterministic(
    toolsDir,
    { allowedExtensions: REPO_CODE_EXTENSIONS, rejectSymlinks: false, skipDirNames: skipDirs },
    files,
    violations,
  );

  if (files.length === 0) {
    violations.push(`Sim import purity audit found 0 files under "${resolvedRoot}" (src/ + tools/).`);
  }

  const parseSync = getOxcParseSync();

  for (const filePath of files) {
    const rel = toPosixRelative(resolvedRoot, filePath);
    const content = readStrictUtf8File(filePath, rel, violations);
    if (content === null) {
      continue;
    }

    const parsed = parseSync(rel, content);
    if (isSafeArray(parsed.errors) && parsed.errors.length > 0) {
      const firstErr = parsed.errors[0]?.message;
      violations.push(
        `${rel}: failed to parse module AST (${typeof firstErr === 'string' ? firstErr : 'syntax error'}).`,
      );
      continue;
    }

    const specifiers: string[] = [];
    walkAstIterative(parsed.program, (node, nodeType) => {
      if (
        nodeType === 'ImportDeclaration' ||
        nodeType === 'ExportNamedDeclaration' ||
        nodeType === 'ExportAllDeclaration' ||
        nodeType === 'ImportExpression' ||
        nodeType === 'TSImportType'
      ) {
        const spec = extractStaticStringFromAstNode(node['source']);
        if (spec !== null) {
          specifiers.push(spec);
        }
        return;
      }
      if (nodeType === 'TSExternalModuleReference') {
        const spec = extractStaticStringFromAstNode(node['expression']);
        if (spec !== null) {
          specifiers.push(spec);
        }
        return;
      }
      if (nodeType === 'CallExpression') {
        const callee = node['callee'];
        const args = node['arguments'];
        if (
          isRecord(callee) &&
          callee['type'] === 'Identifier' &&
          callee['name'] === 'require' &&
          isSafeArray(args) &&
          args.length >= 1
        ) {
          const spec = extractStaticStringFromAstNode(args[0]);
          if (spec !== null) {
            specifiers.push(spec);
          }
        }
      }
    });

    for (const specifier of specifiers) {
      const normalizedSpecifier = specifier.replace(/\\/g, '/');
      const deepMatch = DEEP_SIM_SUBPATH_RE.exec(normalizedSpecifier);
      if (deepMatch !== null) {
        const subpath = deepMatch[1] ?? '';
        if (!ALLOWED_SIM_SUBPATHS.has(subpath)) {
          violations.push(`${rel}: forbidden deep sim import "${specifier}"`);
        }
      }
    }
  }

  violations.sort(compareAscii);
  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    violations,
  };
}

export function auditReleaseToolsCodeQuality(repoRoot: string = REPO_ROOT): StaticAuditResult {
  const rootCheck = validateAuditDirPath(repoRoot, 'repoRoot');
  if (!rootCheck.ok) {
    return {
      ok: false,
      scannedFiles: 0,
      violations: [rootCheck.error],
    };
  }
  const resolvedRoot = rootCheck.resolved;
  const releaseToolsDir = path.join(resolvedRoot, 'tools', 'release');
  const violations: string[] = [];
  const files: string[] = [];

  collectFilesDeterministic(
    releaseToolsDir,
    {
      allowedExtensions: new Set(['.ts']),
      rejectSymlinks: false,
      skipDirNames: new Set(['node_modules', '.git']),
    },
    files,
    violations,
  );

  if (files.length === 0) {
    violations.push(`No TypeScript files found under "${toPosixRelative(resolvedRoot, releaseToolsDir)}".`);
  }

  const parseSync = getOxcParseSync();

  for (const filePath of files) {
    const rel = toPosixRelative(resolvedRoot, filePath);
    const raw = readStrictUtf8File(filePath, rel, violations);
    if (raw === null) {
      continue;
    }

    const parsed = parseSync(rel, raw);
    if (isSafeArray(parsed.errors) && parsed.errors.length > 0) {
      const firstErr = parsed.errors[0]?.message;
      violations.push(
        `${rel}: failed to parse TypeScript AST (${typeof firstErr === 'string' ? firstErr : 'syntax error'}).`,
      );
      continue;
    }

    const seenDirectives = new Set<string>();
    for (const comment of parsed.comments ?? []) {
      const commentText = typeof comment.value === 'string' ? comment.value : '';
      for (const directive of BANNED_DIRECTIVE_PATTERNS) {
        if (!seenDirectives.has(directive.label) && directive.regex.test(commentText)) {
          seenDirectives.add(directive.label);
          violations.push(`${rel}: contains forbidden suppression directive (${directive.label}).`);
        }
      }
    }

    const seenConstructs = new Set<string>();
    const addConstruct = (label: string): void => {
      if (!seenConstructs.has(label)) {
        seenConstructs.add(label);
        violations.push(`${rel}: contains forbidden construct (${label}).`);
      }
    };

    walkAstIterative(parsed.program, (node, nodeType) => {
      if (nodeType === 'TSAnyKeyword') {
        addConstruct(`explicit "${'any'}" type`);
      } else if (nodeType === 'TSEnumDeclaration') {
        addConstruct('non-erasable enum declaration');
      } else if (nodeType === 'TSModuleDeclaration' && node['kind'] !== 'global') {
        addConstruct('non-erasable namespace/module declaration');
      } else if (nodeType === 'TSImportEqualsDeclaration') {
        addConstruct('non-erasable import = require declaration');
      } else if (nodeType === 'TSExportAssignment') {
        addConstruct('non-erasable export = assignment');
      } else if (nodeType === 'TSParameterProperty') {
        addConstruct('non-erasable constructor parameter property');
      } else if (nodeType === 'Decorator') {
        addConstruct('non-erasable decorator syntax');
      }
    });
  }

  violations.sort(compareAscii);
  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    violations,
  };
}

export function auditDistExternalUrls(distDir: string): DistUrlAuditResult {
  const distCheck = validateAuditDirPath(distDir, 'distDir');
  if (!distCheck.ok) {
    return {
      ok: false,
      scannedFiles: 0,
      allowlistedCount: 0,
      violations: [distCheck.error],
    };
  }
  const resolvedDist = distCheck.resolved;
  const ancestorCheck = findForbiddenSymlinkAncestor(resolvedDist);
  if (ancestorCheck.kind === 'symlink') {
    return {
      ok: false,
      scannedFiles: 0,
      allowlistedCount: 0,
      violations: [
        `Build output directory "${resolvedDist}" traverses forbidden symlink ancestor "${ancestorCheck.ancestor}".`,
      ],
    };
  }
  if (ancestorCheck.kind === 'error') {
    return {
      ok: false,
      scannedFiles: 0,
      allowlistedCount: 0,
      violations: [
        `Failed to inspect build output ancestor "${ancestorCheck.ancestor}": ${ancestorCheck.message}`,
      ],
    };
  }
  const violations: string[] = [];
  let allowlistedCount = 0;

  let distStat: fs.Stats | null = null;
  try {
    distStat = fs.lstatSync(resolvedDist);
  } catch {
    distStat = null;
  }
  if (distStat === null || distStat.isSymbolicLink() || !distStat.isDirectory()) {
    return {
      ok: false,
      scannedFiles: 0,
      allowlistedCount: 0,
      violations: [`Build output directory does not exist or is not a regular directory: "${resolvedDist}".`],
    };
  }

  const files: string[] = [];
  collectFilesDeterministic(
    resolvedDist,
    { allowedExtensions: DIST_TEXT_EXTENSIONS, rejectSymlinks: true },
    files,
    violations,
  );

  let scannedFiles = 0;
  for (const filePath of files) {
    const relPosix = toPosixRelative(resolvedDist, filePath);
    const lowerRel = relPosix.toLowerCase();
    if (lowerRel === '.vite/license.md') {
      continue;
    }
    scannedFiles += 1;

    const readRes = readRegularFileSafeBounded({
      filePath,
      maxBytes: DEFAULT_MAX_ARTIFACT_READ_BYTES,
      minBytes: 0,
      label: relPosix,
    });
    if (!readRes.ok) {
      violations.push(`${relPosix}: failed to read file (${readRes.error}).`);
      continue;
    }
    const rawBuf = readRes.buffer;

    let content: string;
    try {
      content = STRICT_UTF8_DECODER.decode(rawBuf);
    } catch (decodeErr: unknown) {
      const msg = formatUnknownError(decodeErr);
      violations.push(`${relPosix}: file is not valid UTF-8 (${msg}).`);
      continue;
    }

    const scanResult = scanArtifactExternalUrls({ relPosixPath: relPosix, content });
    allowlistedCount += scanResult.allowlistedCount;
    for (const finding of scanResult.findings) {
      if (finding.kind === 'external-url') {
        violations.push(`${relPosix}: disallowed external URL "${finding.value}"`);
      } else if (finding.kind === 'css-proto-rel') {
        violations.push(`${relPosix}: disallowed CSS protocol-relative external reference "${finding.value}"`);
      } else if (finding.kind === 'html-proto-rel') {
        violations.push(`${relPosix}: disallowed protocol-relative external reference "${finding.value}"`);
      } else {
        violations.push(`${relPosix}: ${finding.value}`);
      }
    }
  }

  if (scannedFiles === 0) {
    violations.push(`dist external URL audit scanned 0 non-license artifacts in "${resolvedDist}".`);
  }

  violations.sort(compareAscii);
  return {
    ok: violations.length === 0,
    scannedFiles,
    allowlistedCount,
    violations,
  };
}

const MAX_HUMAN_STEP_ERROR_LINES = 16;

function formatUnknownError(err: unknown): string {
  return formatSafeUnknownError(err);
}
const ANSI_ESCAPE_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9:;<=>?]*[ -/]*[@-~]/g;
const NODE_EXPERIMENTAL_WARNING_RE =
  /^(?:\(node:\d+\) ExperimentalWarning:|\(Use `node --trace-warnings)/;
const PASSING_TEST_LINE_RE = /^\s*[✓✔]\s/;
const FAILURE_SALIENT_LINE_RE =
  /^\s*FAIL\b|^\s*[×✕✖]\s|\b(?:AssertionError|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError|Error):|\berror TS\d+:|\bTimed out\b|\bTimeout\b|^\s*❯\s+\S+:\d+|^\s*(?:Expected|Received|Actual):|\bFAILED\b/i;
const TEST_SUMMARY_LINE_RE =
  /^\s*(?:Test Files|Tests)\s+(?:\d+\s+(?:failed|passed|skipped|todo|errors?)\b.*\(\d+\)|no tests\b)\s*$/i;

function stripAnsiCodes(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, '');
}

function cleanDiagnosticLines(raw: string): string[] {
  return raw
    .split(/\r\n|\n|\r/)
    .map((line) => stripAnsiCodes(line).trimEnd())
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !NODE_EXPERIMENTAL_WARNING_RE.test(trimmed);
    });
}

export function extractStepFailureDiagnosticLines(
  stderr: string,
  stdout: string,
  maxLines: number = MAX_HUMAN_STEP_ERROR_LINES,
): string[] {
  const limit = Number.isSafeInteger(maxLines) && maxLines > 0 ? maxLines : MAX_HUMAN_STEP_ERROR_LINES;
  const stderrLines = typeof stderr === 'string' ? cleanDiagnosticLines(stderr) : [];
  const stdoutLines = typeof stdout === 'string' ? cleanDiagnosticLines(stdout) : [];
  if (stderrLines.length === 0 && stdoutLines.length === 0) {
    return [];
  }

  const salient: string[] = [];
  const seenSalient = new Set<string>();
  const summaryMap = new Map<'files' | 'tests', string>();

  const scanStream = (lines: readonly string[]): void => {
    for (const line of lines) {
      if (TEST_SUMMARY_LINE_RE.test(line)) {
        const key = /^\s*Test Files\b/i.test(line) ? 'files' : 'tests';
        summaryMap.set(key, line);
        continue;
      }
      if (!PASSING_TEST_LINE_RE.test(line) && FAILURE_SALIENT_LINE_RE.test(line)) {
        if (!seenSalient.has(line)) {
          seenSalient.add(line);
          salient.push(line);
        }
      }
    }
  };

  // Prioritize stderr before stdout so Vitest failure reports on stderr are never dropped behind passing stdout lines.
  scanStream(stderrLines);
  scanStream(stdoutLines);

  const summaryLines: string[] = [];
  const filesSummary = summaryMap.get('files');
  if (filesSummary !== undefined) {
    summaryLines.push(filesSummary);
  }
  const testsSummary = summaryMap.get('tests');
  if (testsSummary !== undefined) {
    summaryLines.push(testsSummary);
  }

  if (salient.length > 0) {
    const reservedSummary = summaryLines.slice(
      0,
      Math.min(summaryLines.length, Math.max(0, limit - 1)),
    );
    const salientBudget = Math.max(1, limit - reservedSummary.length);
    return [...salient.slice(0, salientBudget), ...reservedSummary];
  }

  // Fallback when no known failure token matched: reserve up to half of slots for stdout (capped by actual stdout lines) so stderr uses any unused stdout capacity.
  const reservedStdout = Math.min(stdoutLines.length, Math.floor(limit / 2));
  const stderrQuota = Math.max(1, limit - reservedStdout);
  const pickedStderr = stderrLines.slice(-stderrQuota);
  const stdoutQuota = Math.max(0, limit - pickedStderr.length);
  const pickedStdout = stdoutQuota > 0 ? stdoutLines.slice(-stdoutQuota) : [];
  return [...pickedStderr, ...pickedStdout];
}

function createBoundedOutputBuffer(maxChars: number = MAX_CAPTURED_OUTPUT_CHARS): {
  readonly append: (chunk: string) => void;
  readonly toString: () => string;
} {
  let chunks: string[] = [];
  let head = 0;
  let totalChars = 0;

  return {
    append(chunk: string): void {
      if (chunk.length === 0) {
        return;
      }
      if (chunk.length >= maxChars) {
        chunks = [chunk.slice(chunk.length - maxChars)];
        head = 0;
        totalChars = maxChars;
        return;
      }
      chunks.push(chunk);
      totalChars += chunk.length;
      while (head < chunks.length - 1 && totalChars - chunks[head]!.length >= maxChars) {
        totalChars -= chunks[head]!.length;
        chunks[head] = '';
        head += 1;
      }
      if (head >= 256 && head * 2 >= chunks.length) {
        chunks = chunks.slice(head);
        head = 0;
      }
    },
    toString(): string {
      if (head >= chunks.length) {
        return '';
      }
      const joined = head === 0 ? chunks.join('') : chunks.slice(head).join('');
      return joined.length <= maxChars ? joined : joined.slice(joined.length - maxChars);
    },
  };
}

const STEP_TIMEOUT_TYPECHECK_MS = 120_000;
const STEP_TIMEOUT_VALIDATE_MS = 120_000;
const STEP_TIMEOUT_PARITY_MS = 180_000;
const STEP_TIMEOUT_TESTS_FAST_MS = 180_000;
const STEP_TIMEOUT_TESTS_FULL_MS = 1_800_000;

function killChildTree(
  child: ReturnType<typeof spawn>,
  onEscalateTimer: (timer: ReturnType<typeof setTimeout>) => void,
): void {
  const pid = child.pid;
  const childAlive = child.exitCode === null && child.signalCode === null;
  if (pid === undefined || pid <= 0) {
    if (childAlive) {
      try {
        child.kill();
      } catch {
        // Ignore already-exited child.
      }
    }
    return;
  }

  if (process.platform === 'win32') {
    if (!childAlive) {
      return;
    }
    const fallbackKill = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      try {
        child.kill();
      } catch {
        // Ignore already-exited child.
      }
    };
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.unref();
      killer.once('error', fallbackKill);
      killer.once('exit', (code) => {
        if (code !== 0) {
          fallbackKill();
        }
      });
    } catch {
      fallbackKill();
    }
    return;
  }

  // POSIX: always signal the detached process group (-pid) even if the leader exited,
  // because non-detached worker grandchildren in PGID pid may still hold stdio pipes open.
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    if (childAlive) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // Already exited.
      }
    }
  }
  const escalate = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Already exited.
        }
      }
    }
  }, 3000);
  escalate.unref();
  onEscalateTimer(escalate);
}

export async function runNodeCommandStep(options: {
  readonly id: string;
  readonly label: string;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<PreflightStepResult> {
  const rawOptions: unknown = options;
  if (!isPlainObject(rawOptions)) {
    throw new Error(
      `Invalid step options "${formatUntrustedValue(rawOptions)}" (expected plain object).`,
    );
  }
  const stepId: unknown = safeReadProp(rawOptions, 'id', 'step options.id');
  if (typeof stepId !== 'string' || stepId.trim().length === 0) {
    throw new Error(
      `Invalid step id "${formatUntrustedValue(stepId)}" (expected non-empty string).`,
    );
  }
  const stepLabel: unknown = safeReadProp(rawOptions, 'label', 'step options.label');
  if (typeof stepLabel !== 'string' || stepLabel.trim().length === 0) {
    throw new Error(
      `Invalid step label "${formatUntrustedValue(stepLabel)}" (expected non-empty string).`,
    );
  }
  const rawCwd: unknown = safeReadProp(rawOptions, 'cwd', 'step options.cwd');
  if (
    typeof rawCwd !== 'string' ||
    rawCwd.trim().length === 0 ||
    /[\x00-\x1f\x7f]/.test(rawCwd)
  ) {
    throw new Error(
      `Invalid step cwd "${formatUntrustedValue(rawCwd)}" (expected non-empty directory path without NUL or ASCII control characters).`,
    );
  }
  const rawCwdWinErr = validateWindowsPathSegments(rawCwd, rawCwd, 'cwd');
  if (rawCwdWinErr !== null) {
    throw new Error(rawCwdWinErr);
  }
  const resolvedCwd = path.resolve(rawCwd);
  const resolvedCwdWinErr = validateWindowsPathSegments(resolvedCwd, rawCwd, 'cwd');
  if (resolvedCwdWinErr !== null) {
    throw new Error(resolvedCwdWinErr);
  }
  const rawArgs: unknown = safeReadProp(rawOptions, 'args', 'step args');
  const rawArgsEntries = safeReadDenseArray(rawArgs, 'step args');
  const validatedArgs: string[] = [];
  for (let i = 0; i < rawArgsEntries.length; i += 1) {
    const arg: unknown = rawArgsEntries[i];
    if (typeof arg !== 'string' || arg.includes('\0')) {
      throw new Error(
        `Invalid step args "${formatUntrustedValue(rawArgs)}" (expected array of NUL-free strings).`,
      );
    }
    validatedArgs.push(arg);
  }
  let validatedExtraEnv: Record<string, string> | null = null;
  const rawExtraEnv: unknown = safeReadProp(rawOptions, 'extraEnv', 'step extraEnv');
  if (rawExtraEnv !== undefined) {
    if (!isPlainObject(rawExtraEnv)) {
      throw new Error(
        `Invalid step extraEnv "${formatUntrustedValue(rawExtraEnv)}" (expected plain object of NUL-free strings).`,
      );
    }
    validatedExtraEnv = {};
    let extraEnvKeys: string[];
    try {
      extraEnvKeys = Object.keys(rawExtraEnv);
    } catch (err: unknown) {
      throw new Error(`Invalid step extraEnv: failed reading keys (${formatSafeUnknownError(err)}).`);
    }
    for (const k of extraEnvKeys) {
      const v: unknown = safeReadProp(rawExtraEnv, k, `step extraEnv[${formatUntrustedValue(k)}]`);
      if (k.length === 0 || k.includes('=') || k.includes('\0') || typeof v !== 'string' || v.includes('\0')) {
        throw new Error(
          `Invalid step extraEnv entry "${formatUntrustedValue(k)}" (expected non-empty NUL/equals-free key and NUL-free string value).`,
        );
      }
      validatedExtraEnv[k] = v;
    }
  }
  const rawTimeoutMs: unknown = safeReadProp(rawOptions, 'timeoutMs', 'step options.timeoutMs');
  if (
    rawTimeoutMs !== undefined &&
    (typeof rawTimeoutMs !== 'number' ||
      !Number.isFinite(rawTimeoutMs) ||
      rawTimeoutMs <= 0 ||
      rawTimeoutMs > MAX_STEP_TIMEOUT_MS)
  ) {
    throw new Error(
      `Invalid timeoutMs "${formatUntrustedValue(rawTimeoutMs)}" for step "${formatUntrustedValue(stepId)}" (expected positive finite number <= ${MAX_STEP_TIMEOUT_MS}).`,
    );
  }
  const validatedTimeoutMs: number | undefined = rawTimeoutMs;
  const validatedSignal = assertOptionalAbortSignal(
    safeReadProp(rawOptions, 'signal', 'step options.signal'),
  );
  const start = performance.now();
  if (validatedSignal?.aborted) {
    return {
      id: stepId,
      label: stepLabel,
      ok: false,
      durationMs: 0,
      summary: 'ABORTED',
      errors: [`${stepLabel} aborted before start.`],
    };
  }

  return new Promise<PreflightStepResult>((resolve) => {
    const stdoutBuf = createBoundedOutputBuffer();
    const stderrBuf = createBoundedOutputBuffer();
    let settled = false;
    let terminationReason: 'ABORTED' | 'TIMEOUT' | null = null;
    let killEscalationTimer: ReturnType<typeof setTimeout> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let forceCloseTimer: ReturnType<typeof setTimeout> | null = null;
    let signalSubscribed = false;
    let preSpawnAborted = false;
    let triggerAbortRef: (() => void) | null = null;

    const cleanupSignalSubscription = (): void => {
      if (signalSubscribed && validatedSignal !== undefined) {
        signalSubscribed = false;
        try {
          validatedSignal.removeEventListener('abort', onAbort);
        } catch {
          // Ignore teardown listener removal errors on custom AbortSignal implementations.
        }
      }
    };

    const onAbort = (): void => {
      if (triggerAbortRef !== null) {
        triggerAbortRef();
      } else {
        preSpawnAborted = true;
      }
    };

    // Subscribe to validatedSignal strictly BEFORE spawn() so a throwing addEventListener
    // or synchronous abort never spawns a child process or leaves timers/pipes orphaned.
    if (validatedSignal !== undefined) {
      if (validatedSignal.aborted) {
        resolve({
          id: stepId,
          label: stepLabel,
          ok: false,
          durationMs: 0,
          summary: 'ABORTED',
          errors: [`${stepLabel} aborted before start.`],
        });
        return;
      }
      try {
        validatedSignal.addEventListener('abort', onAbort, { once: true });
        signalSubscribed = true;
      } catch (err: unknown) {
        resolve({
          id: stepId,
          label: stepLabel,
          ok: false,
          durationMs: 0,
          summary: 'ABORTED',
          errors: [
            `${stepLabel} failed to subscribe to AbortSignal (${formatUnknownError(err)}).`,
          ],
        });
        return;
      }
      if (preSpawnAborted || validatedSignal.aborted) {
        cleanupSignalSubscription();
        resolve({
          id: stepId,
          label: stepLabel,
          ok: false,
          durationMs: 0,
          summary: 'ABORTED',
          errors: [`${stepLabel} aborted before start.`],
        });
        return;
      }
    }

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(process.execPath, validatedArgs, {
        cwd: resolvedCwd,
        env: validatedExtraEnv !== null ? { ...process.env, ...validatedExtraEnv } : process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (err: unknown) {
      cleanupSignalSubscription();
      resolve({
        id: stepId,
        label: stepLabel,
        ok: false,
        durationMs: roundMs(performance.now() - start),
        summary: 'SPAWN_ERROR',
        errors: [`Failed to spawn ${stepLabel}: ${formatUnknownError(err)}`],
      });
      return;
    }

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');

    const finish = (ok: boolean, summary: string, errors: readonly string[]): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutTimer !== null) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      if (killEscalationTimer !== null) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = null;
      }
      if (forceCloseTimer !== null) {
        clearTimeout(forceCloseTimer);
        forceCloseTimer = null;
      }
      cleanupSignalSubscription();
      resolve({
        id: stepId,
        label: stepLabel,
        ok,
        durationMs: roundMs(performance.now() - start),
        summary,
        errors,
      });
    };

    const scheduleForceClose = (delayMs: number): void => {
      if (settled) {
        return;
      }
      if (forceCloseTimer !== null) {
        clearTimeout(forceCloseTimer);
      }
      forceCloseTimer = setTimeout(() => {
        forceCloseTimer = null;
        if (settled) {
          return;
        }
        if (process.platform !== 'win32' && child.pid !== undefined && child.pid > 0) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            // Process group already gone.
          }
        }
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.unref();
          } catch {
            // Ignore unref error on already-exited child.
          }
        }
        try {
          child.stdout?.destroy();
        } catch {
          // Ignore stream teardown errors.
        }
        try {
          child.stderr?.destroy();
        } catch {
          // Ignore stream teardown errors.
        }
        if (terminationReason === 'ABORTED' || validatedSignal?.aborted) {
          finish(false, 'ABORTED', [`${stepLabel} aborted by signal.`]);
        } else if (terminationReason === 'TIMEOUT') {
          finish(false, 'TIMEOUT', [
            `${stepLabel} timed out after ${String(validatedTimeoutMs)}ms.`,
          ]);
        } else {
          finish(false, 'ABORTED', [`${stepLabel} aborted by signal.`]);
        }
      }, delayMs);
      forceCloseTimer.unref();
    };

    const triggerTermination = (reason: 'ABORTED' | 'TIMEOUT'): void => {
      if (settled || terminationReason !== null) {
        return;
      }
      terminationReason = reason;
      killChildTree(child, (timer) => {
        killEscalationTimer = timer;
      });
      const alreadyExited = child.exitCode !== null || child.signalCode !== null;
      scheduleForceClose(alreadyExited ? 250 : 3500);
    };

    triggerAbortRef = (): void => {
      triggerTermination('ABORTED');
    };
    if (preSpawnAborted || validatedSignal?.aborted) {
      triggerTermination('ABORTED');
    }

    if (validatedTimeoutMs !== undefined && !settled) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = null;
        triggerTermination('TIMEOUT');
      }, validatedTimeoutMs);
      timeoutTimer.unref();
    }

    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf.append(chunk);
    });
    child.stderr?.on('data', (chunk: string) => {
      stderrBuf.append(chunk);
    });

    child.once('error', (err) => {
      finish(false, 'SPAWN_ERROR', [`Failed to spawn ${stepLabel}: ${err.message}`]);
    });

    child.once('exit', () => {
      if (!settled && terminationReason !== null) {
        scheduleForceClose(250);
      }
    });

    child.once('close', (code, sig) => {
      if (terminationReason === 'ABORTED' || validatedSignal?.aborted) {
        finish(false, 'ABORTED', [`${stepLabel} aborted by signal.`]);
        return;
      }
      if (terminationReason === 'TIMEOUT') {
        finish(false, 'TIMEOUT', [
          `${stepLabel} timed out after ${String(validatedTimeoutMs)}ms.`,
        ]);
        return;
      }
      if (code === 0 && sig === null) {
        finish(true, 'PASS', []);
        return;
      }
      const diagnosticLines = extractStepFailureDiagnosticLines(
        stderrBuf.toString(),
        stdoutBuf.toString(),
        MAX_HUMAN_STEP_ERROR_LINES - 1,
      );
      const exitDesc = sig !== null ? `signal ${sig}` : `exit code ${String(code)}`;
      finish(false, `FAIL (${exitDesc})`, [
        `${stepLabel} failed with ${exitDesc}.`,
        ...diagnosticLines,
      ]);
    });
  });
}

function resolveToolBinary(specifier: string, fallbackRelPath: string, repoRoot: string): string {
  try {
    return TOOL_REQUIRE.resolve(specifier);
  } catch {
    return path.resolve(repoRoot, 'node_modules', fallbackRelPath);
  }
}

export async function runReleasePreflight(
  rawOptions: RunReleasePreflightOptions,
): Promise<ReleasePreflightReport> {
  const wallStart = performance.now();
  const rawOpts: unknown = rawOptions;
  if (!isPlainObject(rawOpts)) {
    throw new Error(
      `Invalid preflight options "${formatUntrustedValue(rawOpts)}" (expected plain object).`,
    );
  }
  const rawRepoRoot: unknown = safeReadProp(rawOpts, 'repoRoot', 'preflight options.repoRoot');
  const resolvedRepoRoot = resolveSafePreflightRepoRoot(
    rawRepoRoot !== undefined ? rawRepoRoot : REPO_ROOT,
  );
  const rawOutDir: unknown = safeReadProp(rawOpts, 'outDir', 'preflight options.outDir');
  if (
    rawOutDir !== undefined &&
    (typeof rawOutDir !== 'string' ||
      rawOutDir.trim().length === 0 ||
      /[\x00-\x1f\x7f]/.test(rawOutDir))
  ) {
    throw new Error('Option --out-dir requires a non-empty valid path.');
  }
  if (rawOutDir !== undefined) {
    assertSafePreflightOutDirSegments(rawOutDir, rawOutDir);
  }
  const requestedOutDir =
    rawOutDir !== undefined
      ? path.resolve(resolvedRepoRoot, rawOutDir)
      : path.join(resolvedRepoRoot, 'dist');
  assertSafePreflightOutDirSegments(requestedOutDir, rawOutDir ?? requestedOutDir);
  const safeOutDir = assertSafeOutDir(requestedOutDir, resolvedRepoRoot);

  const mode = safeReadProp(rawOpts, 'mode', 'preflight options.mode');
  if (mode !== 'fast' && mode !== 'full') {
    throw new Error(
      `Invalid preflight mode "${formatUntrustedValue(mode)}" (expected "fast" or "full").`,
    );
  }
  const rawTestWorkers: unknown = safeReadProp(rawOpts, 'testWorkers', 'preflight options.testWorkers');
  const testWorkers = rawTestWorkers !== undefined ? rawTestWorkers : 2;
  if (testWorkers !== 1 && testWorkers !== 2) {
    throw new Error(`Invalid testWorkers "${formatUntrustedValue(testWorkers)}" (expected 1 or 2).`);
  }
  const validatedSignal = assertOptionalAbortSignal(
    safeReadProp(rawOpts, 'signal', 'preflight options.signal'),
  );

  const steps: PreflightStepResult[] = [];
  let buildReport: ReleaseBuildReport | null = null;
  let buildOk = false;

  const checkAborted = (): void => {
    if (validatedSignal?.aborted) {
      throw new Error('Release preflight aborted by signal.');
    }
  };

  checkAborted();

  const innerFlag = process.env['NIGHTCODEX_PREFLIGHT_INNER']?.trim().toLowerCase();
  if (innerFlag === '1' || innerFlag === 'true') {
    throw new Error(
      'Refusing recursive release preflight execution while NIGHTCODEX_PREFLIGHT_INNER is set.',
    );
  }

  // 1. Typecheck
  const tscBin = resolveToolBinary('typescript/bin/tsc', path.join('typescript', 'bin', 'tsc'), resolvedRepoRoot);
  steps.push(
    await runNodeCommandStep({
      id: 'typecheck',
      label: 'TypeScript typecheck (tsc --noEmit)',
      cwd: resolvedRepoRoot,
      args: [tscBin, '--noEmit'],
      timeoutMs: STEP_TIMEOUT_TYPECHECK_MS,
      signal: validatedSignal,
    }),
  );
  checkAborted();

  // 2. Dataset validation
  steps.push(
    await runNodeCommandStep({
      id: 'validate:data',
      label: 'Codex dataset validation (validate:data)',
      cwd: resolvedRepoRoot,
      args: ['--import', './tools/balance/ts-loader.mjs', 'tools/balance/validate.ts'],
      timeoutMs: STEP_TIMEOUT_VALIDATE_MS,
      signal: validatedSignal,
    }),
  );
  checkAborted();

  // 3. Strict lockstep parity
  steps.push(
    await runNodeCommandStep({
      id: 'parity:strict',
      label: 'Engine vs simulator strict parity (parity:strict)',
      cwd: resolvedRepoRoot,
      args: ['--import', './tools/balance/ts-loader.mjs', 'tools/balance/parity-check.ts', '--strict'],
      timeoutMs: STEP_TIMEOUT_PARITY_MS,
      signal: validatedSignal,
    }),
  );
  checkAborted();

  // 4. Clean reproducible build + size budgets
  const buildStart = performance.now();
  try {
    buildReport = await runReleaseBuild(
      {
        outDir: safeOutDir,
        verifyReproducible: true,
        json: false,
        help: false,
      },
      resolvedRepoRoot,
      validatedSignal,
    );
    const budgetsOk = buildReport.budgets?.ok === true;
    buildOk = buildReport.ok && buildReport.reproducible === true && budgetsOk;
    const buildErrors: string[] = [...buildReport.diffSummary];
    if (buildReport.budgets === undefined) {
      buildErrors.push('Reproducible release build omitted required budget evaluation.');
    } else if (!buildReport.budgets.ok) {
      for (const v of buildReport.budgets.violations) {
        buildErrors.push(v.message);
      }
    }
    if (!buildOk && buildErrors.length === 0) {
      buildErrors.push('Reproducible release build reported ok=false.');
    }
    steps.push({
      id: 'build:release',
      label: 'Reproducible release build & size budgets (--verify-reproducible)',
      ok: buildOk,
      durationMs: roundMs(performance.now() - buildStart),
      summary: buildOk
        ? `PASS (reproducible=true, budgets=PASS, sha=${buildReport.pass1.manifest.aggregateSha256.slice(0, 12)})`
        : 'FAIL',
      errors: buildErrors,
    });
  } catch (err: unknown) {
    if (validatedSignal?.aborted) {
      throw err;
    }
    const msg = formatUnknownError(err);
    steps.push({
      id: 'build:release',
      label: 'Reproducible release build & size budgets (--verify-reproducible)',
      ok: false,
      durationMs: roundMs(performance.now() - buildStart),
      summary: 'FAIL',
      errors: [msg],
    });
  }
  checkAborted();

  // 5. Originality redline audit (repo + dist)
  const origStart = performance.now();
  const origAudit = auditOriginalityRedline(resolvedRepoRoot, safeOutDir);
  steps.push({
    id: 'audit:originality',
    label: 'Originality redline scan (repo + dist)',
    ok: origAudit.ok,
    durationMs: roundMs(performance.now() - origStart),
    summary: origAudit.ok
      ? `PASS (${origAudit.scannedFiles} files, 0 matches)`
      : `FAIL (${origAudit.violations.length} violation(s))`,
    errors: origAudit.violations,
  });

  // 6. src/sim import purity audit
  const simStart = performance.now();
  const simAudit = auditSimImportPurity(resolvedRepoRoot);
  steps.push({
    id: 'audit:sim-imports',
    label: 'Sim boundary import purity (src/ + tools/)',
    ok: simAudit.ok,
    durationMs: roundMs(performance.now() - simStart),
    summary: simAudit.ok
      ? `PASS (${simAudit.scannedFiles} files, 0 deep imports)`
      : `FAIL (${simAudit.violations.length} violation(s))`,
    errors: simAudit.violations,
  });

  // 7. Release tooling type-safety & strip-only hygiene
  const toolsStart = performance.now();
  const toolsAudit = auditReleaseToolsCodeQuality(resolvedRepoRoot);
  steps.push({
    id: 'audit:release-tools',
    label: 'Release tools strip-only & type-safety hygiene',
    ok: toolsAudit.ok,
    durationMs: roundMs(performance.now() - toolsStart),
    summary: toolsAudit.ok
      ? `PASS (${toolsAudit.scannedFiles} files, 0 violations)`
      : `FAIL (${toolsAudit.violations.length} violation(s))`,
    errors: toolsAudit.violations,
  });

  // 8. Context-aware dist external URL audit
  const urlStart = performance.now();
  const urlAudit = auditDistExternalUrls(safeOutDir);
  steps.push({
    id: 'audit:dist-urls',
    label: 'Offline bundle external URL audit (dist/)',
    ok: urlAudit.ok,
    durationMs: roundMs(performance.now() - urlStart),
    summary: urlAudit.ok
      ? `PASS (${urlAudit.scannedFiles} files, ${urlAudit.allowlistedCount} allowlisted, 0 disallowed)`
      : `FAIL (${urlAudit.violations.length} violation(s))`,
    errors: urlAudit.violations,
  });
  checkAborted();

  // 9. Automated tests (Vitest --maxWorkers=1|2; fast subset or full suite)
  const vitestBin = resolveToolBinary('vitest/vitest.mjs', path.join('vitest', 'vitest.mjs'), resolvedRepoRoot);
  if (mode === 'fast') {
    const missingFastFiles = FAST_TEST_FILES.filter(
      (rel) => !fs.existsSync(path.join(resolvedRepoRoot, ...rel.split('/'))),
    );
    if (missingFastFiles.length > 0) {
      steps.push({
        id: 'tests',
        label: `Vitest release & guardrail suite (--fast, --maxWorkers=${testWorkers})`,
        ok: false,
        durationMs: 0,
        summary: 'FAIL (missing required test files)',
        errors: missingFastFiles.map(
          (rel) => `Required fast-tier guardrail test file is missing: "${rel}".`,
        ),
      });
    } else {
      steps.push(
        await runNodeCommandStep({
          id: 'tests',
          label: `Vitest release & guardrail suite (--fast, ${FAST_TEST_FILES.length} files, --maxWorkers=${testWorkers})`,
          cwd: resolvedRepoRoot,
          args: [vitestBin, 'run', `--maxWorkers=${testWorkers}`, ...FAST_TEST_FILES],
          extraEnv: { NIGHTCODEX_PREFLIGHT_INNER: '1' },
          timeoutMs: STEP_TIMEOUT_TESTS_FAST_MS,
          signal: validatedSignal,
        }),
      );
    }
  } else {
    steps.push(
      await runNodeCommandStep({
        id: 'tests',
        label: `Full Vitest suite (--full, --maxWorkers=${testWorkers})`,
        cwd: resolvedRepoRoot,
        args: [vitestBin, 'run', `--maxWorkers=${testWorkers}`],
        extraEnv: { NIGHTCODEX_PREFLIGHT_INNER: '1' },
        timeoutMs: STEP_TIMEOUT_TESTS_FULL_MS,
        signal: validatedSignal,
      }),
    );
  }
  checkAborted();

  const failureReasons: string[] = [];
  for (const step of steps) {
    if (!step.ok) {
      failureReasons.push(`[${step.id}] ${step.summary}${step.errors[0] !== undefined ? `: ${step.errors[0]}` : ''}`);
    }
  }

  return {
    ok: failureReasons.length === 0,
    mode,
    repoRoot: resolvedRepoRoot,
    outDir: safeOutDir,
    wallDurationMs: roundMs(performance.now() - wallStart),
    steps,
    buildSummary:
      buildReport !== null
        ? {
            ok: buildReport.ok,
            reproducible: buildReport.reproducible,
            budgetsOk: buildReport.budgets?.ok ?? null,
            aggregateSha256: buildReport.pass1.manifest.aggregateSha256,
            manifestSha256: buildReport.pass1.manifestSha256,
          }
        : null,
    failureReasons,
  };
}

export function formatPreflightUsage(): string {
  return [
    'Usage: node --import ./tools/balance/ts-loader.mjs tools/release/preflight.ts [options]',
    '',
    'Options:',
    '  --fast                  Run fast release & guardrail test tier instead of full npm test',
    '  --full                  Run full Vitest suite (default)',
    '  --test-workers <1|2>    Vitest worker cap (default: 2; max 2)',
    '  --out-dir <path>        Build output directory for reproducible build & dist audits (default: ./dist)',
    '  --json                  Emit machine-readable JSON report to stdout',
    '  -h, --help              Show this help message',
  ].join('\n');
}

const VALUE_TAKING_PREFLIGHT_FLAGS: ReadonlySet<string> = new Set([
  '--out-dir',
  '--test-workers',
]);

function formatPreflightFiniteFixed(value: unknown, digits: number): string {
  return formatFiniteFixedNoNegZero(value, digits);
}

export function formatPreflightHumanReport(report: ReleasePreflightReport): string {
  const rawReport: unknown = report;
  if (!isPlainObject(rawReport)) {
    throw new Error(
      `Invalid release preflight report "${formatUntrustedValue(rawReport)}" (expected plain object).`,
    );
  }
  const rawOk = safeReadProp(rawReport, 'ok', 'release preflight report.ok');
  if (typeof rawOk !== 'boolean') {
    throw new Error(
      `Invalid release preflight report.ok "${formatUntrustedValue(rawOk)}" (expected boolean).`,
    );
  }
  const rawSteps = safeReadDenseArray(
    safeReadProp(rawReport, 'steps', 'release preflight report.steps'),
    'release preflight report.steps',
  );
  const stepsSnap: Array<{
    readonly id: string;
    readonly ok: boolean;
    readonly durStr: string;
    readonly summary: string;
    readonly errors: readonly string[];
  }> = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const rawStep: unknown = rawSteps[i];
    if (!isPlainObject(rawStep)) {
      throw new Error(
        `Invalid release preflight report.steps[${i}] "${formatUntrustedValue(rawStep)}" (expected plain object).`,
      );
    }
    const stepOk = safeReadProp(rawStep, 'ok', `release preflight report.steps[${i}].ok`);
    if (typeof stepOk !== 'boolean') {
      throw new Error(
        `Invalid release preflight report.steps[${i}].ok "${formatUntrustedValue(stepOk)}" (expected boolean).`,
      );
    }
    const rawStepErrors = safeReadDenseArray(
      safeReadProp(rawStep, 'errors', `release preflight report.steps[${i}].errors`),
      `release preflight report.steps[${i}].errors`,
    );
    const stepErrorsSnap: string[] = [];
    for (let j = 0; j < rawStepErrors.length; j += 1) {
      stepErrorsSnap.push(formatUntrustedValue(rawStepErrors[j]));
    }
    stepsSnap.push({
      id: formatUntrustedValue(safeReadProp(rawStep, 'id', `release preflight report.steps[${i}].id`)),
      ok: stepOk,
      durStr: formatPreflightFiniteFixed(
        safeReadProp(rawStep, 'durationMs', `release preflight report.steps[${i}].durationMs`),
        1,
      ),
      summary: formatUntrustedValue(
        safeReadProp(rawStep, 'summary', `release preflight report.steps[${i}].summary`),
      ),
      errors: stepErrorsSnap,
    });
  }

  const rawFailureReasons = safeReadDenseArray(
    safeReadProp(rawReport, 'failureReasons', 'release preflight report.failureReasons'),
    'release preflight report.failureReasons',
  );
  const failureReasonsSnap: string[] = [];
  for (let i = 0; i < rawFailureReasons.length; i += 1) {
    failureReasonsSnap.push(formatUntrustedValue(rawFailureReasons[i]));
  }

  const rawBuildSummary = safeReadProp(
    rawReport,
    'buildSummary',
    'release preflight report.buildSummary',
  );
  let buildSummarySnap: {
    readonly aggregateSha256: unknown;
    readonly reproducible: unknown;
    readonly budgetsOk: unknown;
  } | null = null;
  if (rawBuildSummary !== null && rawBuildSummary !== undefined) {
    if (!isPlainObject(rawBuildSummary)) {
      throw new Error(
        `Invalid release preflight report.buildSummary "${formatUntrustedValue(rawBuildSummary)}" (expected plain object or null).`,
      );
    }
    const rawRepro = safeReadProp(
      rawBuildSummary,
      'reproducible',
      'release preflight report.buildSummary.reproducible',
    );
    if (rawRepro !== null && typeof rawRepro !== 'boolean') {
      throw new Error(
        `Invalid release preflight report.buildSummary.reproducible "${formatUntrustedValue(rawRepro)}" (expected boolean or null).`,
      );
    }
    const rawBudgetsOk = safeReadProp(
      rawBuildSummary,
      'budgetsOk',
      'release preflight report.buildSummary.budgetsOk',
    );
    if (rawBudgetsOk !== null && typeof rawBudgetsOk !== 'boolean') {
      throw new Error(
        `Invalid release preflight report.buildSummary.budgetsOk "${formatUntrustedValue(rawBudgetsOk)}" (expected boolean or null).`,
      );
    }
    buildSummarySnap = {
      aggregateSha256: safeReadProp(
        rawBuildSummary,
        'aggregateSha256',
        'release preflight report.buildSummary.aggregateSha256',
      ),
      reproducible: rawRepro,
      budgetsOk: rawBudgetsOk,
    };
  }

  const modeStr = formatUntrustedValue(safeReadProp(rawReport, 'mode', 'release preflight report.mode'));
  const wallStr = formatPreflightFiniteFixed(
    safeReadProp(rawReport, 'wallDurationMs', 'release preflight report.wallDurationMs'),
    2,
  );
  const outDirStr = formatUntrustedValue(
    safeReadProp(rawReport, 'outDir', 'release preflight report.outDir'),
  );

  const lines: string[] = [];
  lines.push(
    `Nightcodex Release Preflight — ${rawOk ? 'PASS' : 'FAIL'} (mode=${modeStr}, ${wallStr} ms)`,
  );
  lines.push(`Output Dir : ${outDirStr}`);
  if (
    buildSummarySnap !== null &&
    buildSummarySnap.aggregateSha256 !== null &&
    buildSummarySnap.aggregateSha256 !== undefined
  ) {
    lines.push(
      `Build SHA  : ${formatUntrustedValue(buildSummarySnap.aggregateSha256)} (reproducible=${formatUntrustedValue(buildSummarySnap.reproducible)}, budgets=${formatUntrustedValue(buildSummarySnap.budgetsOk)})`,
    );
  }
  lines.push('');

  let maxIdLen = 18;
  for (const step of stepsSnap) {
    if (step.id.length > maxIdLen) {
      maxIdLen = step.id.length;
    }
  }
  const idWidth = maxIdLen + 2;
  for (const step of stepsSnap) {
    const statusTag = step.ok ? 'PASS' : 'FAIL';
    lines.push(
      `  [${statusTag}] ${step.id.padEnd(idWidth)} ${`${step.durStr} ms`.padStart(10)}  ${step.summary}`,
    );
    if (!step.ok) {
      for (const err of step.errors.slice(0, MAX_HUMAN_STEP_ERROR_LINES)) {
        lines.push(`         -> ${err}`);
      }
      if (step.errors.length > MAX_HUMAN_STEP_ERROR_LINES) {
        lines.push(`         -> ... (+${step.errors.length - MAX_HUMAN_STEP_ERROR_LINES} more)`);
      }
    }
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
  const wantsJson = wantsJsonFlagFromRawArgs(rawArgs, VALUE_TAKING_PREFLIGHT_FLAGS);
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
    const options = parsePreflightCliArgs(rawArgs, REPO_ROOT);
    if (options.help) {
      process.stdout.write(`${formatPreflightUsage()}\n`);
      return;
    }

    const report = await runReleasePreflight({
      mode: options.mode,
      outDir: options.outDir,
      repoRoot: REPO_ROOT,
      testWorkers: options.testWorkers,
      signal: abortController.signal,
    });

    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatPreflightHumanReport(report)}\n`);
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
