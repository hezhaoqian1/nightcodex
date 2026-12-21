import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ANALYZE_TOP,
  MAX_ANALYZE_TOP,
  analyzeReleaseBundle,
  analyzeRolldownSnapshot,
  formatAnalyzeHumanReport,
  formatAnalyzeMarkdownReport,
  formatAnalyzeUsage,
  parseAnalyzeCliArgs,
  wantsJsonOutputFromRawArgs,
  type ReleaseAnalyzeReport,
  type RolldownBundleSnapshot,
} from '../tools/release/analyze';
import {
  auditOriginalityRedline,
  auditReleaseToolsCodeQuality,
  auditSimImportPurity,
} from '../tools/release/preflight';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeSyntheticSnapshot(overrides?: Partial<RolldownBundleSnapshot>): RolldownBundleSnapshot {
  const repoRoot = '/secret/host/repo';
  return {
    repoRoot,
    metadata: {
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      base: './',
      phaserVersion: '3.90.0',
      viteVersion: '8.4.0',
    },
    buildDurationMs: 123.45,
    chunks: [
      {
        fileName: 'assets/index-11111111.js',
        name: 'index',
        isEntry: true,
        code: `// entry\n${'a'.repeat(1000)}\n`,
        imports: ['assets/sim-core-22222222.js', 'assets/vendor-phaser-33333333.js'],
        dynamicImports: [],
        modules: [
          {
            id: `${repoRoot}/src/main.ts`,
            renderedLength: 600,
            code: 'a'.repeat(600),
            originalBytes: 1200,
          },
          {
            id: `${repoRoot}/src/scenes/index.ts`,
            renderedLength: 400,
            code: null,
            originalBytes: 900,
          },
        ],
      },
      {
        fileName: 'assets/sim-core-22222222.js',
        name: 'sim-core',
        isEntry: false,
        code: `// sim-core\n${'b'.repeat(4000)}\n`,
        imports: [],
        dynamicImports: [],
        modules: [
          {
            id: `${repoRoot}/src/sim/battle/engine.ts`,
            renderedLength: 3000,
            code: 'b'.repeat(3000),
            originalBytes: 6000,
          },
          {
            id: `${repoRoot}/src/sim/index.ts`,
            renderedLength: 1000,
            code: 'b'.repeat(1000),
            originalBytes: 1500,
          },
        ],
      },
      {
        fileName: 'assets/vendor-phaser-33333333.js',
        name: 'vendor-phaser',
        isEntry: false,
        code: `// vendor-phaser\n${'c'.repeat(8000)}\n`,
        imports: [],
        dynamicImports: [],
        modules: [
          {
            id: `${repoRoot}/node_modules/phaser/src/phaser-core.js`,
            renderedLength: 5000,
            code: 'c'.repeat(5000),
            originalBytes: 12000,
          },
          {
            id: `${repoRoot}/node_modules/@scope/pkg/lib/helper.js`,
            renderedLength: 3000,
            code: 'c'.repeat(3000),
            originalBytes: 4000,
          },
          {
            id: '\0vite/preload-helper.js',
            renderedLength: 200,
            code: 'c'.repeat(200),
            originalBytes: null,
          },
        ],
      },
    ],
    assets: [
      { fileName: 'assets/index-99999999.css', rawBytes: 2000, gzipBytes: 600 },
      { fileName: 'index.html', rawBytes: 500, gzipBytes: 250 },
    ],
    moduleInfos: [
      {
        id: `${repoRoot}/src/main.ts`,
        isEntry: true,
        importers: [],
        dynamicImporters: [],
        importedIds: [`${repoRoot}/src/scenes/index.ts`, `${repoRoot}/src/sim/index.ts`],
      },
      {
        id: `${repoRoot}/src/scenes/index.ts`,
        isEntry: false,
        importers: [`${repoRoot}/src/main.ts`],
        dynamicImporters: [],
        importedIds: [`${repoRoot}/node_modules/phaser/src/phaser-core.js`],
      },
      {
        id: `${repoRoot}/src/sim/index.ts`,
        isEntry: false,
        importers: [`${repoRoot}/src/main.ts`],
        dynamicImporters: [],
        importedIds: [`${repoRoot}/src/sim/battle/engine.ts`],
      },
      {
        id: `${repoRoot}/src/sim/battle/engine.ts`,
        isEntry: false,
        importers: [`${repoRoot}/src/sim/index.ts`],
        dynamicImporters: [],
        importedIds: [`${repoRoot}/src/sim/index.ts`], // intentional cycle to prove BFS terminates cleanly
      },
      {
        id: `${repoRoot}/node_modules/phaser/src/phaser-core.js`,
        isEntry: false,
        importers: [`${repoRoot}/src/scenes/index.ts`],
        dynamicImporters: [],
        importedIds: [],
        dynamicallyImportedIds: [`${repoRoot}/node_modules/@scope/pkg/lib/helper.js`],
      },
      {
        id: `${repoRoot}/node_modules/@scope/pkg/lib/helper.js`,
        isEntry: false,
        importers: [],
        dynamicImporters: [`${repoRoot}/node_modules/phaser/src/phaser-core.js`],
        importedIds: [],
      },
    ],
    ...overrides,
  };
}

describe('parseAnalyzeCliArgs & wantsJsonOutputFromRawArgs', () => {
  it('returns documented defaults and parses all space and equals forms', () => {
    expect(parseAnalyzeCliArgs([])).toEqual({
      chunk: null,
      top: DEFAULT_ANALYZE_TOP,
      why: null,
      failOnBudget: false,
      failOnUnassigned: false,
      maxModuleKb: null,
      format: 'human',
      json: false,
      help: false,
    });

    expect(
      parseAnalyzeCliArgs([
        '--chunk',
        'sim-core',
        '--top',
        '15',
        '--why',
        'phaser-core',
        '--fail-on-budget',
        '--fail-on-unassigned',
        '--max-module-kb',
        '42.5',
        '--format',
        'markdown',
      ]),
    ).toEqual({
      chunk: 'sim-core',
      top: 15,
      why: 'phaser-core',
      failOnBudget: true,
      failOnUnassigned: true,
      maxModuleKb: 42.5,
      format: 'markdown',
      json: false,
      help: false,
    });

    expect(
      parseAnalyzeCliArgs([
        '--chunk=vendor-phaser',
        `--top=${MAX_ANALYZE_TOP}`,
        '--why=battle/engine',
        '--max-module-kb=0.25',
        '--json',
        '-h',
      ]),
    ).toEqual({
      chunk: 'vendor-phaser',
      top: MAX_ANALYZE_TOP,
      why: 'battle/engine',
      failOnBudget: false,
      failOnUnassigned: false,
      maxModuleKb: 0.25,
      format: 'json',
      json: true,
      help: true,
    });
  });

  it('rejects duplicates, mutual exclusions, invalid bounds, unknown flags, positionals, and hostile argv; wantsJson handles Proxies safely', () => {
    for (const [args, pattern] of [
      [['--format', 'json', '--json'], /mutually exclusive/i],
      [['--chunk', 'a', '--chunk=b'], /Duplicate --chunk/i],
      [['--top', '5', '--top=6'], /Duplicate --top/i],
      [['--why', 'a', '--why=b'], /Duplicate --why/i],
      [['--max-module-kb', '5', '--max-module-kb=6'], /Duplicate --max-module-kb/i],
      [['--fail-on-budget', '--fail-on-budget'], /Duplicate --fail-on-budget/i],
      [['--fail-on-unassigned', '--fail-on-unassigned'], /Duplicate --fail-on-unassigned/i],
      [['--format', 'human', '--format=markdown'], /Duplicate --format/i],
      [['--json', '--json'], /Duplicate --json/i],
      [['--chunk'], /--chunk requires/i],
      [['--chunk', '--json'], /--chunk requires/i],
      [['--chunk='], /Invalid --chunk/i],
      [['--chunk', 'bad\nchunk'], /Invalid --chunk/i],
      [['--top', '0'], /Invalid --top/i],
      [['--top', String(MAX_ANALYZE_TOP + 1)], /Invalid --top/i],
      [['--top=2.5'], /Invalid --top/i],
      [['--why'], /--why requires/i],
      [['--why', '--json'], /--why requires/i],
      [['--why='], /Invalid --why/i],
      [['--why', 'x'.repeat(201)], /Invalid --why/i],
      [['--max-module-kb', '0'], /Invalid --max-module-kb/i],
      [['--max-module-kb=-5'], /Invalid --max-module-kb/i],
      [['--max-module-kb=NaN'], /Invalid --max-module-kb/i],
      [['--max-module-kb=Infinity'], /Invalid --max-module-kb/i],
      [['--format', 'xml'], /Invalid --format/i],
      [['--unknown-flag'], /Unknown CLI flag/i],
      [['unexpected-positional'], /Unexpected positional/i],
    ] as const) {
      expect(() => parseAnalyzeCliArgs(args), args.join(' ')).toThrow(pattern);
    }

    const sparse: string[] = new Array(2);
    sparse[1] = '--json';
    expect(() => parseAnalyzeCliArgs(sparse)).toThrow(/sparse array hole/i);
    expect(() => parseAnalyzeCliArgs([123 as unknown as string])).toThrow(/Invalid CLI argument/i);

    // wantsJsonOutputFromRawArgs value-taking awareness + Proxy safety
    expect(wantsJsonOutputFromRawArgs(['--chunk', '--json'])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(['--why', '--json'])).toBe(false);
    expect(wantsJsonOutputFromRawArgs(['--format', 'json'])).toBe(true);
    expect(wantsJsonOutputFromRawArgs(['--format=json'])).toBe(true);
    expect(wantsJsonOutputFromRawArgs(['--format', 'markdown'])).toBe(false);

    const rev = Proxy.revocable({}, {});
    rev.revoke();
    expect(wantsJsonOutputFromRawArgs(rev.proxy as unknown as readonly string[])).toBe(false);
    expect(
      wantsJsonOutputFromRawArgs(
        new Proxy(['--json'], {
          get() {
            throw new TypeError('proxy-get-boom');
          },
        }) as unknown as readonly string[],
      ),
    ).toBe(false);
    expect(
      wantsJsonOutputFromRawArgs(
        new Proxy(['--json'], {
          has() {
            throw new TypeError('proxy-has-boom');
          },
        }) as unknown as readonly string[],
      ),
    ).toBe(false);
  });
});

describe('analyzeRolldownSnapshot pure deterministic core', () => {
  it('computes proportional module attribution, logical subtrees, --chunk scoping, and shortest static/dynamic --why chains across cyclic graphs', () => {
    const snap = makeSyntheticSnapshot();
    const full = analyzeRolldownSnapshot(snap, { why: 'helper' });

    expect(full.ok).toBe(true);
    expect(full.totals.jsChunkCount).toBe(3);
    expect(full.totals.moduleCount).toBe(7);
    expect(full.chunkGraph.cycles).toEqual([]);
    expect(full.chunkGraph.unassignedModules).toEqual([]);

    // Zero host path leakage in module IDs
    for (const m of full.modules) {
      expect(m.id).not.toContain('/secret/host/');
    }

    // Subtrees group src/sim/battle, node_modules/phaser, node_modules/@scope/pkg, and virtual/vite
    const subtreeNames = full.subtrees.map((s) => s.subtree);
    expect(subtreeNames).toContain('src/sim/battle');
    expect(subtreeNames).toContain('node_modules/phaser');
    expect(subtreeNames).toContain('node_modules/@scope/pkg');
    expect(subtreeNames).toContain('virtual/vite');

    // --why finds shortest importer chain including dynamic hop
    expect(full.whyMatches.length).toBe(2); // preload-helper + @scope/pkg/lib/helper.js
    const pkgHelperMatch = full.whyMatches.find((w) => w.id.includes('@scope/pkg/lib/helper.js'));
    expect(pkgHelperMatch).toBeDefined();
    expect(pkgHelperMatch?.reachableFromEntry).toBe(true);
    expect(pkgHelperMatch?.chain).toEqual([
      { id: 'src/main.ts', via: 'entry' },
      { id: 'src/scenes/index.ts', via: 'static' },
      { id: 'node_modules/phaser/src/phaser-core.js', via: 'static' },
      { id: 'node_modules/@scope/pkg/lib/helper.js', via: 'dynamic' },
    ]);

    // Cyclic module graph terminates cleanly on --why battle/engine
    const cycleWhy = analyzeRolldownSnapshot(snap, { why: 'battle/engine' });
    expect(cycleWhy.whyMatches.length).toBe(1);
    expect(cycleWhy.whyMatches[0]?.chain.map((h) => h.id)).toEqual([
      'src/main.ts',
      'src/sim/index.ts',
      'src/sim/battle/engine.ts',
    ]);

    // --chunk scopes modules & subtrees; unknown chunk fails closed listing available chunks
    const scoped = analyzeRolldownSnapshot(snap, { chunk: 'sim-core' });
    expect(scoped.ok).toBe(true);
    expect(scoped.modules.every((m) => m.chunkName === 'sim-core')).toBe(true);
    expect(() => analyzeRolldownSnapshot(snap, { chunk: 'nonexistent-chunk' })).toThrow(
      /Unknown --chunk "nonexistent-chunk".*sim-core/i,
    );
  });

  it('enforces chunk-graph cycle failure, --fail-on-unassigned, --max-module-kb, and --fail-on-budget gates', () => {
    // 1. Chunk-graph cycle ALWAYS sets ok: false
    const cyclicSnap = makeSyntheticSnapshot({
      chunks: [
        ...makeSyntheticSnapshot().chunks.slice(0, 1),
        {
          ...makeSyntheticSnapshot().chunks[1]!,
          imports: ['assets/vendor-phaser-33333333.js'],
        },
        {
          ...makeSyntheticSnapshot().chunks[2]!,
          imports: ['assets/sim-core-22222222.js'],
        },
      ],
    });
    const cyclicRep = analyzeRolldownSnapshot(cyclicSnap);
    expect(cyclicRep.ok).toBe(false);
    expect(cyclicRep.chunkGraph.cycles.length).toBeGreaterThanOrEqual(1);

    // 2. --fail-on-unassigned catches stray src/** file landing in index chunk
    const leakedSnap = makeSyntheticSnapshot();
    const leakedEntry = {
      ...leakedSnap.chunks[0]!,
      modules: [
        ...leakedSnap.chunks[0]!.modules,
        { id: '/secret/host/repo/src/misc/orphan.ts', renderedLength: 500, code: 'x'.repeat(500) },
      ],
    };
    const leakedRep = analyzeRolldownSnapshot(
      { ...leakedSnap, chunks: [leakedEntry, ...leakedSnap.chunks.slice(1)] },
      { failOnUnassigned: true },
    );
    expect(leakedRep.ok).toBe(false);
    expect(leakedRep.chunkGraph.unassignedModules.map((u) => u.id)).toEqual(['src/misc/orphan.ts']);
    expect(leakedRep.gates.checks.find((c) => c.id === 'unassigned-modules')?.ok).toBe(false);

    // 3. --max-module-kb gate enforces scoped & global ceilings
    const tightMod = analyzeRolldownSnapshot(makeSyntheticSnapshot(), {
      chunk: 'sim-core',
      maxModuleKb: 2,
    });
    expect(tightMod.ok).toBe(false);
    expect(tightMod.gates.checks.find((c) => c.id === 'max-module-kb')?.ok).toBe(false);

    // 4. --fail-on-budget fails when required chunk or ceiling fails
    const tightBudget = analyzeRolldownSnapshot(makeSyntheticSnapshot(), {
      failOnBudget: true,
    });
    expect(tightBudget.ok).toBe(false);
    expect(tightBudget.budgets.ok).toBe(false);
    expect(tightBudget.gates.checks.find((c) => c.id === 'budget')?.ok).toBe(false);
  });
});

describe('analyzeReleaseBundle security, formatters, and real Vite write:false integration', () => {
  it('rejects hostile options, symlink/fs-root repoRoot, and pre-aborted AbortSignal upfront', async () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    await expect(
      analyzeReleaseBundle(rev.proxy as unknown as Parameters<typeof analyzeReleaseBundle>[0]),
    ).rejects.toThrow(/Invalid analyzeReleaseBundle options/i);

    await expect(
      analyzeReleaseBundle({ top: null as unknown as number }),
    ).rejects.toThrow(/Invalid top/i);

    await expect(
      analyzeReleaseBundle({ failOnBudget: 'true' as unknown as boolean }),
    ).rejects.toThrow(/Invalid failOnBudget/i);

    const ac = new AbortController();
    ac.abort();
    await expect(analyzeReleaseBundle({ signal: ac.signal })).rejects.toThrow(/aborted by signal/i);

    const fsRoot = path.parse(REPO_ROOT).root;
    await expect(analyzeReleaseBundle({ repoRoot: fsRoot })).rejects.toThrow(/filesystem root/i);

    const linkHost = makeTempDir('nc-analyze-link-');
    const juncRepo = path.join(linkHost, 'linked-repo');
    fs.symlinkSync(REPO_ROOT, juncRepo, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(analyzeReleaseBundle({ repoRoot: juncRepo })).rejects.toThrow(
      /symbolic link|junction/i,
    );
  });

  it('hardens formatters against hostile reports/Proxies, redacts host paths by default, avoids -0.00/empty spans, and runs O(N) on 250k backslashes', () => {
    const rep = analyzeRolldownSnapshot(makeSyntheticSnapshot(), { why: 'phaser-core' });
    const usage = formatAnalyzeUsage();
    expect(usage).toContain('--chunk');
    expect(usage).toContain('--why');
    expect(usage).toContain('--fail-on-unassigned');
    expect(usage).toContain('--max-module-kb');

    const human = formatAnalyzeHumanReport(rep);
    expect(human).toContain('Nightcodex Release Bundle Analysis — PASS');
    expect(human).toContain('vendor-phaser');

    const md = formatAnalyzeMarkdownReport(rep);
    expect(md).toContain('# Nightcodex Release Bundle Analysis — PASS');
    expect(md).not.toContain('\r');
    expect(md).not.toContain('/secret/host/');
    expect(md).not.toContain('``');

    const mdWithPaths = formatAnalyzeMarkdownReport(rep, { includePaths: true });
    expect(mdWithPaths).toContain('/secret/host/repo');

    // Hostile non-plain report & revoked Proxy throw domain Error, never TypeError
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    for (const bad of [null, 'bad', 123, [], rev.proxy]) {
      for (const fmt of [formatAnalyzeHumanReport, formatAnalyzeMarkdownReport]) {
        expect(() => {
          try {
            fmt(bad as unknown as ReleaseAnalyzeReport);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid release analyze report/i);
      }
    }
    for (const emptyObj of [Object.create(null), new Date()]) {
      for (const fmt of [formatAnalyzeHumanReport, formatAnalyzeMarkdownReport]) {
        expect(() => {
          try {
            fmt(emptyObj as unknown as ReleaseAnalyzeReport);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid report\.ok/i);
      }
    }

    // Linear O(N) Markdown escaping on 250k backslashes + pure BiDi cell + -0.00 / -2B / +2B headroom + null-repoRoot host path scrubbing
    const huge = `mod${'\\'.repeat(250_000)}|tail`;
    const bigRep: ReleaseAnalyzeReport = {
      ...rep,
      repoRoot: null,
      buildDurationMs: -0.001,
      chunks: [
        { ...rep.chunks[0]!, rawHeadroomBytes: -2, overBudget: true },
        { ...rep.chunks[1]!, rawHeadroomBytes: 2, overBudget: false },
      ],
      chunkGraph: {
        ...rep.chunkGraph,
        cycles: ['\u202e\u2066'],
        danglingImports: ['index -> D:\\external-secret\\missing.js'],
      },
      modules: [
        { ...rep.modules[0]!, id: huge },
        { ...rep.modules[1]!, id: '\u202e\u2066' },
      ],
    };
    const t0 = performance.now();
    const bigMd = formatAnalyzeMarkdownReport(bigRep);
    expect(performance.now() - t0).toBeLessThan(350);
    expect(bigMd).not.toContain('``');
    expect(bigMd).not.toContain('-0.00');
    expect(bigMd).not.toContain('+0.00');
    expect(bigMd).toContain('-<0.01');
    expect(bigMd).toContain('+<0.01');
    expect(bigMd).not.toContain('external-secret');
    expect(bigMd).toContain('Dangling Import');

    const t1 = performance.now();
    const bigMdRaw = formatAnalyzeMarkdownReport(bigRep, { includePaths: true });
    expect(performance.now() - t1).toBeLessThan(350);
    expect(bigMdRaw).toContain(`${'\\'.repeat(500_000)}\\|tail`);

    // Throwing property getter on nested report object throws domain Error, never TypeError
    const throwingMetadata = { ...rep.metadata };
    Object.defineProperty(throwingMetadata, 'packageName', {
      enumerable: true,
      get() {
        throw new TypeError('getter-boom');
      },
    });
    for (const fmt of [formatAnalyzeHumanReport, formatAnalyzeMarkdownReport]) {
      expect(() => {
        try {
          fmt({ ...rep, metadata: throwingMetadata });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid report\.metadata\.packageName: failed reading property/i);
    }

    // Virtual \0-prefixed host paths stripped cleanly
    const virtRep = analyzeRolldownSnapshot(
      makeSyntheticSnapshot({
        chunks: [
          {
            ...makeSyntheticSnapshot().chunks[0]!,
            modules: [
              ...makeSyntheticSnapshot().chunks[0]!.modules,
              { id: '\0/secret/host/repo/index.html?html-proxy&index=0.js', renderedLength: 100, code: 'x'.repeat(100) },
            ],
          },
        ],
      }),
    );
    expect(virtRep.modules.every((m) => !m.id.includes('/secret/host/'))).toBe(true);
    expect(virtRep.modules.some((m) => m.id === 'virtual:index.html?html-proxy&index=0.js')).toBe(true);

    // Non-revoked array Proxy with throwing length/has throws domain Error, never TypeError
    const hasBoom = new Proxy(['x'], {
      has() {
        throw new TypeError('has-boom');
      },
    });
    const lenBoom = new Proxy([], {
      get(t, p) {
        if (p === 'length') throw new TypeError('len-boom');
        return Reflect.get(t, p);
      },
    });
    for (const hostile of [
      { ...rep, chunks: hasBoom as unknown as ReleaseAnalyzeReport['chunks'] },
      { ...rep, modules: lenBoom as unknown as ReleaseAnalyzeReport['modules'] },
      { ...rep, subtrees: hasBoom as unknown as ReleaseAnalyzeReport['subtrees'] },
    ]) {
      expect(() => {
        try {
          formatAnalyzeMarkdownReport(hostile);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid report\./i);
    }
  });

  it('analyzes the real Nightcodex production build in-memory (write: false, dist/ untouched), passes CLI smoke, and passes all static audits', async () => {
    const distDir = path.join(REPO_ROOT, 'dist');
    const existedBefore = fs.existsSync(distDir);
    const manifestBefore = existedBefore && fs.existsSync(path.join(distDir, 'build-manifest.json'))
      ? fs.lstatSync(path.join(distDir, 'build-manifest.json')).mtimeMs
      : null;

    const live = await analyzeReleaseBundle({
      repoRoot: REPO_ROOT,
      why: 'phaser-slim',
      failOnBudget: true,
      failOnUnassigned: true,
    });

    expect(live.ok).toBe(true);
    expect(live.chunkGraph.cycles).toEqual([]);
    expect(live.chunkGraph.unassignedModules).toEqual([]);
    expect(live.budgets.ok).toBe(true);
    expect(live.chunks.length).toBeGreaterThanOrEqual(11);
    const livePhaserChunk = live.chunks.find((c) => c.chunkName === 'vendor-phaser');
    expect(livePhaserChunk).toBeDefined();
    expect(livePhaserChunk!.rawBytes).toBeLessThanOrEqual(420_000);
    expect(livePhaserChunk!.gzipBytes).toBeLessThanOrEqual(120_000);
    expect(live.chunks.some((c) => c.chunkName === 'sim-core')).toBe(true);
    expect(live.chunks.some((c) => c.chunkName === 'data-codex')).toBe(true);
    expect(live.whyMatches.some((w) => w.id.includes('phaser-slim'))).toBe(true);
    expect(
      live.modules.some((m) =>
        /TweenManager|LoaderPlugin|GamepadPlugin|KeyboardPlugin|DataManagerPlugin|time\/Clock\.js|loader\/filetypes\/|requestVideoFrame|GraphicsFactory|TextFactory|SpriteFactory|LayerFactory/.test(
          m.id,
        ),
      ),
    ).toBe(false);
    for (const m of live.modules) {
      expect(m.id).not.toContain(REPO_ROOT);
    }

    // Strictly zero writes to dist/
    expect(fs.existsSync(distDir)).toBe(existedBefore);
    if (manifestBefore !== null) {
      expect(fs.lstatSync(path.join(distDir, 'build-manifest.json')).mtimeMs).toBe(manifestBefore);
    }

    // Static repo audits
    expect(auditReleaseToolsCodeQuality(REPO_ROOT).ok).toBe(true);
    expect(auditSimImportPurity(REPO_ROOT).ok).toBe(true);
    expect(auditOriginalityRedline(REPO_ROOT).ok).toBe(true);

    // Node v26 strip-only CLI subprocess checks
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv['NIGHTCODEX_PREFLIGHT_INNER'];

    const helpProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/analyze.ts', '--help'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(helpProc.status).toBe(0);
    expect(helpProc.stdout).toContain('tools/release/analyze.ts');

    const flagAsValueProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/analyze.ts', '--chunk', '--json'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(flagAsValueProc.status).toBe(1);
    expect(flagAsValueProc.stdout.trim()).toBe('');
    expect(flagAsValueProc.stderr).toMatch(/Error: Option --chunk requires/i);

    const jsonErrProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/analyze.ts', '--format', 'json', '--unknown-flag'],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(jsonErrProc.status).toBe(1);
    const parsedErr = JSON.parse(jsonErrProc.stdout) as { ok: boolean; error: string };
    expect(parsedErr.ok).toBe(false);
    expect(parsedErr.error).toMatch(/Unknown CLI flag/i);

    const liveJsonProc = spawnSync(
      process.execPath,
      [
        '--import',
        './tools/balance/ts-loader.mjs',
        'tools/release/analyze.ts',
        '--chunk',
        'sim-core',
        '--why',
        'battle',
        '--top',
        '5',
        '--fail-on-budget',
        '--fail-on-unassigned',
        '--json',
      ],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(liveJsonProc.status).toBe(0);
    const liveJson = JSON.parse(liveJsonProc.stdout) as ReleaseAnalyzeReport;
    expect(liveJson.ok).toBe(true);
    expect(liveJson.filters.chunk).toBe('sim-core');
    expect(liveJson.modules.every((m) => m.chunkName === 'sim-core')).toBe(true);
    expect(liveJson.whyMatches.length).toBeGreaterThan(0);

    const liveMdProc = spawnSync(
      process.execPath,
      [
        '--import',
        './tools/balance/ts-loader.mjs',
        'tools/release/analyze.ts',
        '--top',
        '5',
        '--format',
        'markdown',
      ],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(liveMdProc.status).toBe(0);
    expect(liveMdProc.stdout).toContain('# Nightcodex Release Bundle Analysis — PASS');
    expect(liveMdProc.stdout).not.toContain(REPO_ROOT);

    // P2 #3(e): CLI subprocess exits 1 on gate failure (--max-module-kb 0.01)
    const gateFailProc = spawnSync(
      process.execPath,
      [
        '--import',
        './tools/balance/ts-loader.mjs',
        'tools/release/analyze.ts',
        '--chunk',
        'sim-core',
        '--max-module-kb',
        '0.01',
        '--json',
      ],
      { cwd: REPO_ROOT, env: cleanEnv, encoding: 'utf8', windowsHide: true },
    );
    expect(gateFailProc.status).toBe(1);
    const gateFailJson = JSON.parse(gateFailProc.stdout) as ReleaseAnalyzeReport;
    expect(gateFailJson.ok).toBe(false);
    expect(gateFailJson.gates.ok).toBe(false);
    expect(gateFailJson.gates.checks.find((c) => c.id === 'max-module-kb')?.ok).toBe(false);
  });

  it('Commit 23 R1 P1 #1–#4: fixes normalizeModuleId recursion/virtual host leak, O(K^2)/reverse-BFS DoS, duplicate/dot-slash fileName, and Proxy budgets', async () => {
    // P1 #1: 20k virtual: prefixes (no stack overflow) + \0virtual: single-prefix & zero host path leak
    const base = makeSyntheticSnapshot();
    const virtRep = analyzeRolldownSnapshot({
      ...base,
      chunks: [
        {
          ...base.chunks[0]!,
          modules: [
            { id: `${'virtual:'.repeat(20_000)}a`, renderedLength: 100, code: 'a'.repeat(100) },
            { id: '\0virtual:my-plugin', renderedLength: 100, code: 'b'.repeat(100) },
            { id: '\0virtual:/secret/host/repo/src/x.ts', renderedLength: 100, code: 'c'.repeat(100) },
            { id: 'virtual:\0/secret/host/repo/src/y.ts', renderedLength: 100, code: 'd'.repeat(100) },
          ],
        },
        ...base.chunks.slice(1),
      ],
    });
    const modIds = virtRep.modules.map((m) => m.id);
    expect(modIds).toContain('virtual:a');
    expect(modIds).toContain('virtual:my-plugin');
    expect(modIds).toContain('virtual:src/x.ts');
    expect(modIds).toContain('virtual:src/y.ts');
    for (const id of modIds) {
      expect(id).not.toContain('/secret/host/');
      expect(id).not.toContain('virtual:virtual:');
    }

    // P1 #2a: extraRootPrefixes length capped upfront (no O(K^2) hang)
    const manyPrefixes = Array.from({ length: 300 }, (_, i) => `/prefix/${i}`);
    expect(() =>
      analyzeRolldownSnapshot({ ...base, extraRootPrefixes: manyPrefixes }),
    ).toThrow(/extraRootPrefixes/i);

    // P1 #2b: 2,000-node unreachable chain + pure unreachable cycle runs fast via single multi-source BFS
    const chainLen = 2000;
    const unreachModules = Array.from({ length: chainLen }, (_, i) => ({
      id: `/secret/host/repo/src/unreach/m${i}.ts`,
      renderedLength: 10,
      code: 'x'.repeat(10),
    }));
    const unreachInfos = Array.from({ length: chainLen }, (_, i) => ({
      id: `/secret/host/repo/src/unreach/m${i}.ts`,
      isEntry: false,
      importers: i > 0 ? [`/secret/host/repo/src/unreach/m${i - 1}.ts`] : [],
      dynamicImporters: [],
      importedIds: i + 1 < chainLen ? [`/secret/host/repo/src/unreach/m${i + 1}.ts`] : [],
      dynamicallyImportedIds: [],
    }));
    unreachModules.push(
      { id: '/secret/host/repo/src/unreach/cycA.ts', renderedLength: 10, code: 'x'.repeat(10) },
      { id: '/secret/host/repo/src/unreach/cycB.ts', renderedLength: 10, code: 'x'.repeat(10) },
    );
    unreachInfos.push(
      {
        id: '/secret/host/repo/src/unreach/cycA.ts',
        isEntry: false,
        importers: ['/secret/host/repo/src/unreach/cycB.ts'],
        dynamicImporters: [],
        importedIds: ['/secret/host/repo/src/unreach/cycB.ts'],
        dynamicallyImportedIds: [],
      },
      {
        id: '/secret/host/repo/src/unreach/cycB.ts',
        isEntry: false,
        importers: ['/secret/host/repo/src/unreach/cycA.ts'],
        dynamicImporters: [],
        importedIds: ['/secret/host/repo/src/unreach/cycA.ts'],
        dynamicallyImportedIds: [],
      },
    );
    const tBfs = performance.now();
    const unreachRep = analyzeRolldownSnapshot(
      {
        ...base,
        chunks: [
          ...base.chunks,
          {
            fileName: 'assets/unreach-55555555.js',
            name: 'unreach',
            isEntry: false,
            code: 'x'.repeat(20_000),
            imports: [],
            dynamicImports: [],
            modules: unreachModules,
          },
        ],
        moduleInfos: [...(base.moduleInfos ?? []), ...unreachInfos],
      },
      { why: 'src/unreach/' },
    );
    expect(performance.now() - tBfs).toBeLessThan(350);
    const leafMatch = unreachRep.whyMatches.find((w) => w.id === 'src/unreach/m1999.ts');
    expect(leafMatch?.reachableFromEntry).toBe(false);
    expect(leafMatch?.chain[0]).toEqual({ id: 'src/unreach/m0.ts', via: 'entry' });
    expect(leafMatch?.chain.at(-1)).toEqual({ id: 'src/unreach/m1999.ts', via: 'static' });
    const cycMatch = unreachRep.whyMatches.find((w) => w.id === 'src/unreach/cycA.ts');
    expect(cycMatch?.reachableFromEntry).toBe(false);
    expect(cycMatch?.chain).toEqual([{ id: 'src/unreach/cycA.ts', via: 'entry' }]);

    // P1 #3: duplicate normalized chunk/asset fileName & './' blank fileName fail closed upfront
    expect(() =>
      analyzeRolldownSnapshot({
        ...base,
        chunks: [
          base.chunks[0]!,
          { ...base.chunks[1]!, imports: ['assets/vendor-phaser-33333333.js'] },
          { ...base.chunks[1]!, fileName: './assets/sim-core-22222222.js', imports: [] },
          { ...base.chunks[2]!, imports: ['assets/sim-core-22222222.js'] },
        ],
      }),
    ).toThrow(/Duplicate snapshot\.chunks.*fileName/i);

    expect(() =>
      analyzeRolldownSnapshot({
        ...base,
        assets: [
          { fileName: 'assets/index-99999999.css', rawBytes: 100, gzipBytes: 50 },
          { fileName: './assets/index-99999999.css', rawBytes: 100, gzipBytes: 50 },
        ],
      }),
    ).toThrow(/Duplicate snapshot\.assets.*fileName/i);

    expect(() =>
      analyzeRolldownSnapshot({
        ...base,
        chunks: [{ ...base.chunks[0]!, fileName: './   ' }, ...base.chunks.slice(1)],
      }),
    ).toThrow(/Invalid snapshot\.chunks\[0\]\.fileName/i);

    expect(() =>
      analyzeRolldownSnapshot({
        ...base,
        assets: [{ fileName: './', rawBytes: 10, gzipBytes: 10 }],
      }),
    ).toThrow(/Invalid snapshot\.assets\[0\]\.fileName/i);

    // P1 #4: hostile non-revoked Proxy budgets throw wrapped domain Error (never TypeError) and cap length
    const throwingBudgets = new Proxy(
      {},
      {
        get() {
          throw new TypeError('budget-proxy-get-boom');
        },
      },
    );
    const hugeReqChunksBudgets = {
      maxTotalJsRawBytes: 10_000_000,
      maxTotalJsGzipBytes: 10_000_000,
      maxTotalCssRawBytes: 10_000_000,
      maxTotalCssGzipBytes: 10_000_000,
      maxUnknownJsChunkRawBytes: 10_000_000,
      maxUnknownJsChunkGzipBytes: 10_000_000,
      requiredChunks: new Proxy([], {
        get(t, p) {
          if (p === 'length') return 1_000_000_000;
          return Reflect.get(t, p);
        },
      }),
      chunkBudgets: {},
    };
    const throwingOwnKeysBudgets = {
      maxTotalJsRawBytes: 10_000_000,
      maxTotalJsGzipBytes: 10_000_000,
      maxTotalCssRawBytes: 10_000_000,
      maxTotalCssGzipBytes: 10_000_000,
      maxUnknownJsChunkRawBytes: 10_000_000,
      maxUnknownJsChunkGzipBytes: 10_000_000,
      requiredChunks: [],
      chunkBudgets: new Proxy(
        {},
        {
          ownKeys() {
            throw new TypeError('chunk-budgets-ownkeys-boom');
          },
        },
      ),
    };
    for (const badBudgets of [throwingBudgets, hugeReqChunksBudgets, throwingOwnKeysBudgets]) {
      expect(() => {
        try {
          analyzeRolldownSnapshot(base, {
            budgets: badBudgets as unknown as Parameters<typeof analyzeRolldownSnapshot>[1] extends {
              budgets?: infer B;
            }
              ? B
              : never,
          });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid .*budget/i);
    }
    await expect(
      analyzeReleaseBundle({
        budgets: throwingBudgets as unknown as NonNullable<
          Parameters<typeof analyzeReleaseBundle>[0]
        >['budgets'],
      }),
    ).rejects.toThrow(/Invalid .*budget/i);
  });

  it('Commit 23 R1 P2 #1–#3: rejects 1e308 overflow & -0, guards plugin write override, formats n/a kB, and tests dangling/zero-byte/multi-file/BOM/symlink', async () => {
    const base = makeSyntheticSnapshot();

    // P2 #1: 1e308 rejected upfront (no Infinity / JSON null), and -0 normalized to +0
    expect(() =>
      analyzeRolldownSnapshot({
        ...base,
        chunks: [
          {
            ...base.chunks[0]!,
            modules: [{ id: '/secret/host/repo/src/main.ts', renderedLength: 1e308 }],
          },
          ...base.chunks.slice(1),
        ],
      }),
    ).toThrow(/renderedLength/i);
    expect(() =>
      analyzeRolldownSnapshot({
        ...base,
        assets: [{ fileName: 'assets/a.css', rawBytes: 1e308, gzipBytes: 10 }],
      }),
    ).toThrow(/rawBytes/i);

    const negZeroRep = analyzeRolldownSnapshot({
      ...base,
      chunks: [
        {
          ...base.chunks[0]!,
          code: '',
          modules: [
            {
              id: '/secret/host/repo/src/main.ts',
              renderedLength: -0,
              code: '',
              originalBytes: -0,
            },
          ],
        },
        ...base.chunks.slice(1),
      ],
      assets: [{ fileName: 'assets/empty.css', rawBytes: -0, gzipBytes: -0 }],
    });
    const zeroMod = negZeroRep.modules.find((m) => m.id === 'src/main.ts');
    expect(zeroMod).toBeDefined();
    expect(Object.is(zeroMod?.renderedBytes, -0)).toBe(false);
    expect(Object.is(zeroMod?.renderedKb, -0)).toBe(false);
    expect(Object.is(zeroMod?.originalBytes, -0)).toBe(false);
    expect(Object.is(negZeroRep.totals.cssRawBytes, -0)).toBe(false);
    expect(Object.is(negZeroRep.totals.cssDecimalKb, -0)).toBe(false);

    // P2 #2b: Markdown gate with unit='kB' and non-finite actual/limit renders 'n/a', never 'n/a kB'
    const nanGateMd = formatAnalyzeMarkdownReport({
      ...negZeroRep,
      gates: {
        ok: false,
        checks: [
          {
            id: 'max-module-kb',
            ok: false,
            actual: Number.NaN,
            limit: Number.POSITIVE_INFINITY,
            unit: 'kB',
            message: 'nan check',
          },
        ],
        failures: ['nan check'],
      },
    });
    expect(nanGateMd).not.toContain('n/a kB');
    expect(nanGateMd).toContain('| `max-module-kb` | `FAIL` | n/a | n/a | nan check |');

    // P2 #3a: danglingImports forces report.ok === false independently of --fail-*
    const danglingRep = analyzeRolldownSnapshot({
      ...base,
      chunks: [
        { ...base.chunks[0]!, imports: ['assets/missing-deadbeef.js'] },
        ...base.chunks.slice(1),
      ],
    });
    expect(danglingRep.ok).toBe(false);
    expect(danglingRep.chunkGraph.danglingImports).toEqual(['index -> assets/missing-deadbeef.js']);

    // P2 #3c: multi-file chunk name aggregation & label disambiguation
    const multiFileRep = analyzeRolldownSnapshot({
      ...base,
      chunks: [
        base.chunks[0]!,
        { ...base.chunks[1]!, fileName: 'assets/sim-core-22222222.js', code: 'b'.repeat(2000) },
        { ...base.chunks[1]!, fileName: 'assets/sim-core-99999999.js', code: 'b'.repeat(3000), imports: ['assets/missing.js'] },
        base.chunks[2]!,
      ],
    });
    const simChunks = multiFileRep.chunks.filter((c) => c.chunkName === 'sim-core');
    expect(simChunks.length).toBe(2);
    expect(simChunks[0]?.rawHeadroomBytes).toBe(simChunks[1]?.rawHeadroomBytes);
    expect(multiFileRep.chunkGraph.danglingImports[0]).toContain('sim-core (assets/sim-core-99999999.js)');

    // P2 #3d + P2 #2a: package.json BOM / invalid UTF-8 / symlink, vite.config.ts symlink, and plugin config() write:true override defense
    const tmpRepo = makeTempDir('nc-analyze-repo-guard-');
    fs.writeFileSync(path.join(tmpRepo, 'vite.config.ts'), 'export default {};\n', 'utf8');
    fs.writeFileSync(path.join(tmpRepo, 'package.json'), '\uFEFF{"name":"x","version":"1.0.0"}', 'utf8');
    await expect(analyzeReleaseBundle({ repoRoot: tmpRepo })).rejects.toThrow(/UTF-8 BOM/i);

    fs.writeFileSync(path.join(tmpRepo, 'package.json'), Buffer.from([0xff, 0xfe, 0x00]));
    await expect(analyzeReleaseBundle({ repoRoot: tmpRepo })).rejects.toThrow(/UTF-8/i);

    const symTarget = path.join(tmpRepo, 'real.json');
    fs.writeFileSync(symTarget, '{"name":"x","version":"1.0.0"}', 'utf8');
    fs.rmSync(path.join(tmpRepo, 'package.json'));
    let createdPkgSymlink = false;
    try {
      fs.symlinkSync(symTarget, path.join(tmpRepo, 'package.json'));
      createdPkgSymlink = true;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) {
        throw err;
      }
    }
    if (createdPkgSymlink) {
      try {
        await expect(analyzeReleaseBundle({ repoRoot: tmpRepo })).rejects.toThrow(
          /symlink|symbolic link|regular/i,
        );
      } finally {
        fs.rmSync(path.join(tmpRepo, 'package.json'), { force: true });
      }
    }

    // Symlink/junction vite.config.ts is also rejected upfront (junction works without Windows Developer Mode)
    const symCfgRepo = makeTempDir('nc-analyze-sym-cfg-');
    const realCfgTarget = makeTempDir('nc-analyze-sym-cfg-target-');
    fs.symlinkSync(
      realCfgTarget,
      path.join(symCfgRepo, 'vite.config.ts'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expect(analyzeReleaseBundle({ repoRoot: symCfgRepo })).rejects.toThrow(
      /Refusing vite\.config\.ts.*regular non-symlink/i,
    );

    // Plugin config() trying to force build.write = true MUST NOT write dist/
    const pluginRepo = makeTempDir('nc-analyze-plugin-write-');
    fs.writeFileSync(
      path.join(pluginRepo, 'package.json'),
      '{"name":"t","version":"0.1.0","type":"module"}\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(pluginRepo, 'index.html'),
      '<!doctype html><html><body><script type="module" src="/src/main.ts"></script></body></html>\n',
      'utf8',
    );
    fs.mkdirSync(path.join(pluginRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginRepo, 'src', 'main.ts'), 'console.log("ok");\n', 'utf8');
    fs.writeFileSync(
      path.join(pluginRepo, 'vite.config.ts'),
      `export default {
  plugins: [
    {
      name: 'try-force-write',
      config() {
        return { build: { write: true, emptyOutDir: true } };
      },
    },
  ],
};\n`,
      'utf8',
    );
    const pluginRep = await analyzeReleaseBundle({ repoRoot: pluginRepo });
    expect(pluginRep.chunks.length).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(path.join(pluginRepo, 'dist'))).toBe(false);
  });

  it('Commit 24b Retro P1 #6 & P2 #7: reconciles JS assets in totals/budgets and compares --max-module-kb against exact bytes', () => {
    const base = makeSyntheticSnapshot();
    const withJsAsset = analyzeRolldownSnapshot({
      ...base,
      assets: [
        ...(base.assets ?? []),
        { fileName: 'assets/worker-22222222.js', rawBytes: 200_000, gzipBytes: 60_000 },
      ],
    });
    const baseOnlyJs = analyzeRolldownSnapshot(base);
    expect(withJsAsset.totals.jsRawBytes).toBe(baseOnlyJs.totals.jsRawBytes + 200_000);
    expect(withJsAsset.totals.jsGzipBytes).toBe(baseOnlyJs.totals.jsGzipBytes + 60_000);

    // JS asset sharing a logical chunk name updates chunk overBudget/headroom consistently with budgets
    const tightCustomBudgets = {
      maxTotalJsRawBytes: 10_000_000,
      maxTotalJsGzipBytes: 10_000_000,
      maxTotalCssRawBytes: 10_000_000,
      maxTotalCssGzipBytes: 10_000_000,
      maxUnknownJsChunkRawBytes: 10_000_000,
      maxUnknownJsChunkGzipBytes: 10_000_000,
      requiredChunks: [],
      chunkBudgets: {
        'sim-core': { maxRawBytes: 10_000, maxGzipBytes: 10_000 },
      },
    };
    const sharedJsAsset = analyzeRolldownSnapshot(
      {
        ...base,
        assets: [{ fileName: 'assets/sim-core-99999999.js', rawBytes: 8000, gzipBytes: 2000 }],
      },
      { budgets: tightCustomBudgets, failOnBudget: true },
    );
    expect(sharedJsAsset.budgets.ok).toBe(false);
    expect(sharedJsAsset.chunks.find((c) => c.chunkName === 'sim-core')?.overBudget).toBe(true);

    // P2 #7: exact byte comparison for --max-module-kb (1004 B > 1.00 kB, 4 B > 0.001 kB)
    const exact1004 = analyzeRolldownSnapshot(
      {
        ...base,
        chunks: [
          {
            fileName: 'assets/index-11111111.js',
            name: 'index',
            isEntry: true,
            code: 'a'.repeat(1004),
            imports: [],
            dynamicImports: [],
            modules: [{ id: '/secret/host/repo/src/main.ts', renderedLength: 1004, code: 'a'.repeat(1004) }],
          },
        ],
        assets: [],
        moduleInfos: [],
      },
      { maxModuleKb: 1.0 },
    );
    expect(exact1004.ok).toBe(false);
    expect(exact1004.gates.checks.find((c) => c.id === 'max-module-kb')?.ok).toBe(false);

    const exact4 = analyzeRolldownSnapshot(
      {
        ...base,
        chunks: [
          {
            fileName: 'assets/index-11111111.js',
            name: 'index',
            isEntry: true,
            code: 'abcd',
            imports: [],
            dynamicImports: [],
            modules: [{ id: '/secret/host/repo/src/main.ts', renderedLength: 4, code: 'abcd' }],
          },
        ],
        assets: [],
        moduleInfos: [],
      },
      { maxModuleKb: 0.001 },
    );
    expect(exact4.ok).toBe(false);
    expect(exact4.gates.checks.find((c) => c.id === 'max-module-kb')?.ok).toBe(false);
  });

  it('Commit 24b Retro P2 #10: analyzeReleaseBundle runs level-9 gzipSync strictly once per emitted chunk and asset (zero double asset compression)', async () => {
    const miniRepo = makeTempDir('nightcodex-analyze-gzip-once-');
    fs.writeFileSync(
      path.join(miniRepo, 'package.json'),
      JSON.stringify({
        name: 'gzip-once-fixture',
        version: '0.1.0',
        dependencies: { phaser: '3.90.0' },
        devDependencies: { vite: '8.4.0' },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(miniRepo, 'index.html'),
      '<!doctype html><html><head><link rel="stylesheet" href="./src/style.css"></head><body><script type="module" src="./src/main.ts"></script></body></html>\n',
      'utf8',
    );
    fs.mkdirSync(path.join(miniRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(miniRepo, 'src', 'style.css'), 'body { color: #eef; }\n', 'utf8');
    fs.writeFileSync(path.join(miniRepo, 'src', 'main.ts'), 'export const answer = 42;\nconsole.log(answer);\n', 'utf8');
    fs.writeFileSync(
      path.join(miniRepo, 'vite.config.ts'),
      'export default { base: "./", build: { manifest: true } };\n',
      'utf8',
    );

    const gzipSpy = vi.spyOn(zlib, 'gzipSync');
    try {
      const rep = await analyzeReleaseBundle({ repoRoot: miniRepo });
      expect(rep.chunks.length).toBeGreaterThanOrEqual(1);
      expect(rep.totals.assetCount).toBeGreaterThanOrEqual(2);
      // Every chunk is gzipped once in analyzeRolldownSnapshot and every selected final asset is gzipped once in analyzeReleaseBundle
      expect(gzipSpy).toHaveBeenCalledTimes(rep.chunks.length + rep.totals.assetCount);
    } finally {
      gzipSpy.mockRestore();
    }
  });

  it('Commit 24c P2 #4: round2 does not overflow finite 1e308 buildDurationMs to Infinity', () => {
    const base = makeSyntheticSnapshot();
    const extremeRep = analyzeRolldownSnapshot({
      ...base,
      buildDurationMs: 1e308,
    });
    expect(Number.isFinite(extremeRep.buildDurationMs)).toBe(true);
    expect(extremeRep.buildDurationMs).toBe(1e308);
    expect(formatAnalyzeHumanReport(extremeRep)).not.toContain('n/a ms');
  });

  it('Post-C25 Audit P1-2 & P2-1: reconciles JS assets into report.chunks/scope shares and formats --max-module-kb limits without rounding contradictions', () => {
    const base = makeSyntheticSnapshot();
    const customBudgets = {
      maxTotalJsRawBytes: 10_000_000,
      maxTotalJsGzipBytes: 10_000_000,
      maxTotalCssRawBytes: 10_000_000,
      maxTotalCssGzipBytes: 10_000_000,
      maxUnknownJsChunkRawBytes: 300_000,
      maxUnknownJsChunkGzipBytes: 90_000,
      requiredChunks: [],
      chunkBudgets: {
        'sim-core': { maxRawBytes: 10_000, maxGzipBytes: 10_000 },
      },
    };
    const jsAssetsSnapshot = {
      ...base,
      chunks: [
        {
          fileName: 'assets/sim-core-11111111.js',
          name: 'sim-core',
          isEntry: true,
          code: 's'.repeat(4000),
          imports: [],
          dynamicImports: [],
          modules: [
            {
              id: '/secret/host/repo/src/sim/core.ts',
              renderedLength: 4000,
              code: 's'.repeat(4000),
            },
          ],
        },
      ],
      assets: [
        { fileName: 'assets/sim-core-99999999.js', rawBytes: 8000, gzipBytes: 2000 },
        { fileName: 'assets/worker-22222222.js', rawBytes: 350_000, gzipBytes: 50_000 },
        { fileName: 'assets/index-99999999.css', rawBytes: 2000, gzipBytes: 600 },
      ],
      moduleInfos: [],
    };
    const rep = analyzeRolldownSnapshot(jsAssetsSnapshot, {
      budgets: customBudgets,
      failOnBudget: true,
    });
    // Standalone JS asset 'worker' is visible in report.chunks and marked overBudget
    const workerChunk = rep.chunks.find((c) => c.chunkName === 'worker');
    expect(workerChunk).toBeDefined();
    expect(workerChunk?.rawBytes).toBe(350_000);
    expect(workerChunk?.rawHeadroomBytes).toBe(-50_000);
    expect(workerChunk?.overBudget).toBe(true);
    // Sibling JS asset 'assets/sim-core-99999999.js' is also in report.chunks so sum(chunks.rawBytes) === totals.jsRawBytes
    const simCoreChunks = rep.chunks.filter((c) => c.chunkName === 'sim-core');
    expect(simCoreChunks.length).toBe(2);
    expect(simCoreChunks.reduce((s, c) => s + c.rawBytes, 0)).toBe(12_000);
    expect(rep.chunks.reduce((s, c) => s + c.rawBytes, 0)).toBe(rep.totals.jsRawBytes);
    expect(rep.totals.jsChunkCount).toBe(rep.chunks.length);
    expect(rep.totals.assetCount).toBe(1); // Only non-JS asset (CSS)
    // Unscoped subtree shareOfScopePct MUST match modules[0].shareOfTotalJsPct (same denominator totalJsRawBytes)
    expect(rep.subtrees[0]?.shareOfScopePct).toBe(rep.modules[0]?.shareOfTotalJsPct);
    // --chunk worker MUST be accepted
    const workerScoped = analyzeRolldownSnapshot(jsAssetsSnapshot, {
      budgets: customBudgets,
      chunk: 'worker',
    });
    expect(workerScoped.filters.chunk).toBe('worker');

    // P2-1: maxModuleKb=1.006 must NOT round limitLabel up to 1.01 in failure message
    const makeSingleModSnap = (bytes: number) => ({
      ...base,
      chunks: [
        {
          fileName: 'assets/sim-core-11111111.js',
          name: 'sim-core',
          isEntry: true,
          code: 'x'.repeat(bytes),
          imports: [],
          dynamicImports: [],
          modules: [{ id: '/secret/host/repo/src/sim/a.ts', renderedLength: bytes, code: 'x'.repeat(bytes) }],
        },
      ],
      assets: [],
      moduleInfos: [],
    });
    const over1007 = analyzeRolldownSnapshot(makeSingleModSnap(1007), { maxModuleKb: 1.006 });
    expect(over1007.ok).toBe(false);
    const msg1007 = over1007.gates.checks.find((c) => c.id === 'max-module-kb')?.message ?? '';
    expect(msg1007).toContain('exceed 1.006 kB');
    expect(msg1007).toContain('at 1.007 kB');

    const over1010 = analyzeRolldownSnapshot(makeSingleModSnap(1010), { maxModuleKb: 1.006 });
    expect(over1010.ok).toBe(false);
    const msg1010 = over1010.gates.checks.find((c) => c.id === 'max-module-kb')?.message ?? '';
    expect(msg1010).toContain('exceed 1.006 kB');

    // R2 P2-1: passing path at exact 3-decimal boundary (1006 B <= 1.006 kB) must NOT emit "max: 1.01 kB"
    const pass1006 = analyzeRolldownSnapshot(makeSingleModSnap(1006), { maxModuleKb: 1.006 });
    expect(pass1006.ok).toBe(true);
    const msg1006 = pass1006.gates.checks.find((c) => c.id === 'max-module-kb')?.message ?? '';
    expect(msg1006).toContain('<= 1.006 kB');
    expect(msg1006).toContain('max: 1.006 kB');
    expect(msg1006).not.toContain('max: 1.01 kB');

    // R4 #3 (P2): formatAnalyzeMarkdownReport Gates table preserves 3-decimal & sub-0.01 kB precision (no 1.01 vs 1.01 or 0.00 vs 0.00 contradiction)
    const mdOver1007 = formatAnalyzeMarkdownReport(over1007);
    expect(mdOver1007).toContain('| 1.007 kB | 1.006 kB |');
    const mdPass1006 = formatAnalyzeMarkdownReport(pass1006);
    expect(mdPass1006).toContain('| 1.006 kB | 1.006 kB |');
    const over4B = analyzeRolldownSnapshot(makeSingleModSnap(4), { maxModuleKb: 0.001 });
    expect(over4B.ok).toBe(false);
    const mdOver4B = formatAnalyzeMarkdownReport(over4B);
    expect(mdOver4B).toContain('| 0.004 kB | 0.001 kB |');
  });

  it('Commit 25c (P2-6): formatAnalyzeMarkdownReport Gates table never emits -0.00/-0.000 kB or rounded-equal FAIL contradictions', () => {
    const baseRep = analyzeRolldownSnapshot(makeSyntheticSnapshot());
    const syntheticGatesRep = {
      ...baseRep,
      ok: false,
      gates: {
        ok: false,
        checks: [
          { id: 'max-module-kb' as const, ok: true, actual: -0.001, limit: 100, unit: 'kB' as const, message: 'tiny neg 2' },
          { id: 'max-module-kb' as const, ok: true, actual: -0.0001, limit: 100, unit: 'kB' as const, message: 'tiny neg 3' },
          { id: 'max-module-kb' as const, ok: false, actual: 100.0004, limit: 100, unit: 'kB' as const, message: 'sub-0.0005 fail' },
          { id: 'max-module-kb' as const, ok: true, actual: 99.9996, limit: 99.9999, unit: 'kB' as const, message: 'sub-0.0005 pass' },
        ],
        failures: ['sub-0.0005 fail'],
      },
    };
    const md = formatAnalyzeMarkdownReport(syntheticGatesRep);
    expect(md).not.toContain('-0.00 kB');
    expect(md).not.toContain('-0.000 kB');
    expect(md).toContain('| -0.001 kB | 100.00 kB |');
    expect(md).toContain('| -0.0001 kB | 100.00 kB |');
    expect(md).toContain('| 100.0004 kB | 100.00 kB |');
    expect(md).toContain('| 99.9996 kB | 99.9999 kB |');

    // Commit 25d (Retro F7): non-finite buildDurationMs renders "n/a" (never "n/a ms") in both human and Markdown reports
    const nanDurRep = { ...baseRep, buildDurationMs: Number.NaN };
    const nanHuman = formatAnalyzeHumanReport(nanDurRep);
    const nanMd = formatAnalyzeMarkdownReport(nanDurRep);
    expect(nanHuman).not.toContain('n/a ms');
    expect(nanHuman).toContain(', n/a, write=false)');
    expect(nanMd).not.toContain('n/a ms');
    expect(nanMd).toContain(', n/a, in-memory `write: false`)');
  });
});
