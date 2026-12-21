import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { runReleaseBuild, type BuildManifest } from '../tools/release/build';
import {
  buildDeterministicTarGz,
  createDerivedVerifiedArchiveReport,
  formatPackHumanReport,
  formatPackUsage,
  formatSha256FileLine,
  lookupVerifiedArchiveBinding,
  packReleaseArchive,
  parseAndValidateDeterministicTarGz,
  parsePackCliArgs,
  parseSha256FileContent,
  verifyAndReadReleaseArchive,
  verifyReleaseArchive,
  type TarInputEntry,
} from '../tools/release/pack';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..');
const PACK_CLI_PATH = path.join(REPO_ROOT, 'tools', 'release', 'pack.ts');
const TS_LOADER_SPEC = './tools/balance/ts-loader.mjs';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toDecimalKb(bytes: number): number {
  return Math.round((bytes / 1000) * 100) / 100;
}

function stripNodeExperimentalWarnings(stderr: string): string {
  return stderr
    .split(/\r?\n/)
    .filter(
      (line) =>
        line.trim().length > 0 &&
        !/^\(node:\d+\) ExperimentalWarning:/.test(line) &&
        !/^\(Use `node --trace-warnings/.test(line),
    )
    .join('\n');
}

function writeOctal(header: Buffer, offset: number, length: number, value: number): void {
  const octal = value.toString(8).padStart(length - 1, '0');
  header.write(`${octal}\0`, offset, length, 'ascii');
}

function finalizeTarHeaderChecksum(header: Buffer): Buffer {
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += header[i]!;
  }
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function makeRawTarHeader(opts: {
  readonly name: string;
  readonly prefix?: string;
  readonly mode?: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly size?: number;
  readonly mtime?: number;
  readonly typeflag?: string;
  readonly magic?: string;
  readonly version?: string;
  readonly linkname?: string;
  readonly uname?: string;
  readonly gname?: string;
  readonly devmajor?: number;
  readonly devminor?: number;
  readonly padByte?: number;
}): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(opts.name, 0, 100, 'utf8');
  writeOctal(header, 100, 8, opts.mode ?? (opts.typeflag === '5' ? 0o755 : 0o644));
  writeOctal(header, 108, 8, opts.uid ?? 0);
  writeOctal(header, 116, 8, opts.gid ?? 0);
  writeOctal(header, 124, 12, opts.size ?? 0);
  writeOctal(header, 136, 12, opts.mtime ?? 0);
  header.write(opts.typeflag ?? '0', 156, 1, 'ascii');
  if (opts.linkname !== undefined) {
    header.write(opts.linkname, 157, 100, 'utf8');
  }
  header.write(opts.magic ?? 'ustar\0', 257, 6, 'ascii');
  header.write(opts.version ?? '00', 263, 2, 'ascii');
  if (opts.uname !== undefined) {
    header.write(opts.uname, 265, 32, 'ascii');
  }
  if (opts.gname !== undefined) {
    header.write(opts.gname, 297, 32, 'ascii');
  }
  writeOctal(header, 329, 8, opts.devmajor ?? 0);
  writeOctal(header, 337, 8, opts.devminor ?? 0);
  if (opts.prefix !== undefined && opts.prefix.length > 0) {
    header.write(opts.prefix, 345, 155, 'utf8');
  }
  if (opts.padByte !== undefined) {
    header[505] = opts.padByte;
  }
  return finalizeTarHeaderChecksum(header);
}

function gzipDeterministicRaw(tarBuf: Buffer): Buffer {
  const gz = zlib.gzipSync(tarBuf, { level: 9 });
  gz[4] = 0;
  gz[5] = 0;
  gz[6] = 0;
  gz[7] = 0;
  gz[9] = 0x03;
  return gz;
}

const REQUIRED_CHUNK_PREFIXES = [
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
] as const;

/**
 * Creates a minimal, valid synthetic release file set that satisfies ALL manifest,
 * budget, HTML5 shell, .vite/manifest.json, .vite/license.md, and offline URL invariants.
 */
function createSyntheticReleaseFiles(overrides?: {
  readonly extraFiles?: ReadonlyArray<TarInputEntry>;
  readonly htmlContent?: string;
  readonly licenseContent?: string;
  readonly manifestMutator?: (manifest: BuildManifest) => Record<string, unknown>;
  readonly viteManifestMutator?: (viteManifest: Record<string, unknown>) => Record<string, unknown>;
}): TarInputEntry[] {
  const baseFiles = new Map<string, Buffer>();

  const viteManifest: Record<string, unknown> = {
    'index.html': {
      file: 'assets/index-AAA11111.js',
      src: 'index.html',
      isEntry: true,
      css: ['assets/index-CCC11111.css'],
      imports: REQUIRED_CHUNK_PREFIXES.filter((p) => p !== 'index').map((p) => `_${p}`),
    },
  };

  for (const prefix of REQUIRED_CHUNK_PREFIXES) {
    const filePath = `assets/${prefix}-AAA11111.js`;
    const body =
      prefix === 'vendor-phaser'
        ? '/* Phaser 3.90.0 banner https://phaser.io */\nexport const phaserCore = 1;\n'
        : `export const chunk_${prefix.replace(/-/g, '_')} = 1;\n`;
    baseFiles.set(filePath, Buffer.from(body, 'utf8'));
    if (prefix !== 'index') {
      viteManifest[`_${prefix}`] = { file: filePath };
    }
  }

  baseFiles.set(
    'assets/index-CCC11111.css',
    Buffer.from('body { background: #0B0F1A; color: #EDE6D6; }\n', 'utf8'),
  );

  const finalViteManifest =
    overrides?.viteManifestMutator !== undefined
      ? overrides.viteManifestMutator(viteManifest)
      : viteManifest;
  baseFiles.set('.vite/manifest.json', Buffer.from(`${JSON.stringify(finalViteManifest, null, 2)}\n`, 'utf8'));

  baseFiles.set(
    '.vite/license.md',
    Buffer.from(
      overrides?.licenseContent ?? '# Licenses\n\n## phaser@3.90.0\nMIT License — Phaser\n',
      'utf8',
    ),
  );

  baseFiles.set(
    'index.html',
    Buffer.from(
      overrides?.htmlContent ??
        [
          '<!doctype html>',
          '<html lang="zh-CN">',
          '<head>',
          '  <meta charset="utf-8">',
          '  <link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E">',
          '  <link rel="stylesheet" href="./assets/index-CCC11111.css">',
          '  <script type="module" src="./assets/index-AAA11111.js"></script>',
          '</head>',
          '<body><div id="app"></div></body>',
          '</html>',
          '',
        ].join('\n'),
      'utf8',
    ),
  );

  for (const extra of overrides?.extraFiles ?? []) {
    baseFiles.set(extra.path, extra.content);
  }

  const sortedPaths = Array.from(baseFiles.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let totalRaw = 0;
  let totalGzip = 0;
  let jsRaw = 0;
  let jsGzip = 0;
  let cssRaw = 0;
  let cssGzip = 0;
  let htmlRaw = 0;
  let htmlGzip = 0;

  const filesMeta: BuildManifest['files'][number][] = [];
  const aggregateLines: string[] = [];

  for (const p of sortedPaths) {
    const buf = baseFiles.get(p)!;
    const rawBytes = buf.byteLength;
    const gzipBytes = zlib.gzipSync(buf, { level: 9 }).byteLength;
    const sha256 = sha256Hex(buf);
    const kind =
      p === 'index.html' || p.endsWith('.html')
        ? 'html'
        : p.endsWith('.js') || p.endsWith('.mjs')
          ? 'js'
          : p.endsWith('.css')
            ? 'css'
            : p === '.vite/manifest.json'
              ? 'manifest'
              : p === '.vite/license.md'
                ? 'license'
                : 'other';

    totalRaw += rawBytes;
    totalGzip += gzipBytes;
    if (kind === 'js') {
      jsRaw += rawBytes;
      jsGzip += gzipBytes;
    } else if (kind === 'css') {
      cssRaw += rawBytes;
      cssGzip += gzipBytes;
    } else if (kind === 'html') {
      htmlRaw += rawBytes;
      htmlGzip += gzipBytes;
    }

    filesMeta.push({
      path: p,
      kind,
      rawBytes,
      decimalKb: toDecimalKb(rawBytes),
      gzipBytes,
      gzipDecimalKb: toDecimalKb(gzipBytes),
      sha256,
    });
    aggregateLines.push(`${p}\0${rawBytes}\0${sha256}\n`);
  }

  const manifest: BuildManifest = {
    schemaVersion: 1,
    packageName: 'nightcodex',
    packageVersion: '0.1.0',
    viteVersion: '8.4.0',
    phaserVersion: '3.90.0',
    base: './',
    entry: {
      html: 'index.html',
      scripts: ['./assets/index-AAA11111.js'],
      stylesheets: ['./assets/index-CCC11111.css'],
    },
    files: filesMeta,
    totals: {
      fileCount: filesMeta.length,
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
    aggregateSha256: sha256Hex(aggregateLines.join('')),
  };

  const finalManifest =
    overrides?.manifestMutator !== undefined
      ? overrides.manifestMutator(manifest)
      : manifest;
  baseFiles.set('build-manifest.json', Buffer.from(`${JSON.stringify(finalManifest, null, 2)}\n`, 'utf8'));

  return Array.from(baseFiles.entries()).map(([entryPath, content]) => ({
    path: entryPath,
    content,
  }));
}

function writeArchiveWithSha256(
  dir: string,
  archiveName: string,
  gzBuf: Buffer,
  shaOverride?: string,
): { readonly archivePath: string; readonly sha256FilePath: string } {
  const archivePath = path.join(dir, archiveName);
  const sha256FilePath = `${archivePath}.sha256`;
  fs.writeFileSync(archivePath, gzBuf);
  const shaContent = shaOverride ?? formatSha256FileLine(sha256Hex(gzBuf), archiveName);
  fs.writeFileSync(sha256FilePath, shaContent, 'utf8');
  return { archivePath, sha256FilePath };
}

function writeEntriesToDir(dir: string, entries: readonly TarInputEntry[]): void {
  for (const entry of entries) {
    const abs = path.join(dir, ...entry.path.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, entry.content);
  }
}

describe('1. Deterministic tar.gz encoding, RFC 1952 gzip header & USTAR fields', () => {
  it('produces bit-for-bit identical archives across shuffled input order and separate calls', () => {
    const entriesA: TarInputEntry[] = [
      { path: 'index.html', content: Buffer.from('<!doctype html><html></html>\n', 'utf8') },
      { path: '.vite/manifest.json', content: Buffer.from('{"a":1}\n', 'utf8') },
      { path: 'assets/nested/sub/chunk.js', content: Buffer.from('export const x = 42;\n', 'utf8') },
      { path: 'assets/index.css', content: Buffer.from('body{}\n', 'utf8') },
    ];
    const entriesB: TarInputEntry[] = [entriesA[2]!, entriesA[0]!, entriesA[3]!, entriesA[1]!];

    const gz1 = buildDeterministicTarGz(entriesA);
    const gz2 = buildDeterministicTarGz(entriesB);
    expect(gz1.equals(gz2)).toBe(true);
    expect(sha256Hex(gz1)).toBe(sha256Hex(gz2));

    // Exact RFC 1952 gzip header invariants: ID1=1f, ID2=8b, CM=08, FLG=00, MTIME=00000000, OS=03
    expect(gz1[0]).toBe(0x1f);
    expect(gz1[1]).toBe(0x8b);
    expect(gz1[2]).toBe(0x08);
    expect(gz1[3]).toBe(0x00);
    expect(gz1.subarray(4, 8).equals(Buffer.from([0, 0, 0, 0]))).toBe(true);
    expect(gz1[9]).toBe(0x03);

    // Inspect raw USTAR headers inside the inflated tar stream
    const tarBuf = zlib.gunzipSync(gz1);
    const firstHeader = tarBuf.subarray(0, 512);
    expect(firstHeader.subarray(257, 263).toString('ascii')).toBe('ustar\0');
    expect(firstHeader.subarray(263, 265).toString('ascii')).toBe('00');
    expect(firstHeader[156]).toBe(0x35); // directory first
    expect(firstHeader.subarray(100, 107).toString('ascii')).toBe('0000755');
    expect(firstHeader.subarray(108, 115).toString('ascii')).toBe('0000000');
    expect(firstHeader.subarray(116, 123).toString('ascii')).toBe('0000000');
    expect(firstHeader.subarray(136, 147).toString('ascii')).toBe('00000000000');

    const parsed = parseAndValidateDeterministicTarGz(gz1);
    expect(parsed.directories).toEqual(['.vite/', 'assets/', 'assets/nested/', 'assets/nested/sub/']);
    expect(parsed.files.map((f) => f.path)).toEqual([
      '.vite/manifest.json',
      'assets/index.css',
      'assets/nested/sub/chunk.js',
      'index.html',
    ]);
  });

  it('rejects empty entries, duplicates, case-insensitive collisions, zero-byte files, and unsafe paths', () => {
    expect(() => buildDeterministicTarGz([])).toThrow(/0 file entries/i);
    expect(() =>
      buildDeterministicTarGz([
        { path: 'a.txt', content: Buffer.from('1') },
        { path: 'a.txt', content: Buffer.from('2') },
      ]),
    ).toThrow(/Duplicate/i);
    expect(() =>
      buildDeterministicTarGz([
        { path: 'assets/App.js', content: Buffer.from('1') },
        { path: 'assets/app.js', content: Buffer.from('2') },
      ]),
    ).toThrow(/Case-insensitive/i);
    expect(() => buildDeterministicTarGz([{ path: 'empty.txt', content: Buffer.alloc(0) }])).toThrow(
      /Zero-byte/i,
    );
    for (const [badPath, expectedRe] of [
      ['', /Archive entry path must be non-empty/i],
      ['/abs.js', /absolute paths are forbidden/i],
      ['C:\\win.js', /contains control characters or backslashes/i],
      ['a\\b.js', /contains control characters or backslashes/i],
      ['../escape.js', /empty or traversal segment is forbidden/i],
      ['a/../b.js', /empty or traversal segment is forbidden/i],
      ['dir/', /must not end with "\/"/i],
      ['a\0b.js', /contains control characters or backslashes/i],
    ] as const) {
      expect(() => {
        try {
          buildDeterministicTarGz([{ path: badPath, content: Buffer.from('ok') }]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }, badPath).toThrow(expectedRe);
    }
  });
});

describe('2. USTAR UTF-8 byte-length boundaries (prefix<=155B, name<=100B)', () => {
  it('splits multi-byte UTF-8 paths crossing 100B into prefix+name and round-trips exact 155B+100B boundaries', () => {
    // Multi-byte UTF-8 path: 3-byte CJK chars exceeding 100 UTF-8 bytes despite < 100 JS code units
    const cjkDir = '资源目录一二三四五六七八九十'; // 14 chars * 3 bytes = 42 bytes
    const cjkPath = `${cjkDir}/${cjkDir}/夜谱脚本文件名称测试验证.js`; // 42+1+42+1+36 = 122 UTF-8 bytes
    expect(cjkPath.length).toBeLessThan(100);
    expect(Buffer.byteLength(cjkPath, 'utf8')).toBeGreaterThan(100);

    // Exact ASCII 155-byte prefix + '/' + 100-byte name (max POSIX USTAR path = 256 bytes)
    const prefix155 = `${'p'.repeat(77)}/${'q'.repeat(77)}`; // 77 + 1 + 77 = 155 bytes
    const name100 = `${'n'.repeat(97)}.js`; // 100 bytes
    expect(Buffer.byteLength(prefix155, 'utf8')).toBe(155);
    expect(Buffer.byteLength(name100, 'utf8')).toBe(100);
    const maxPath = `${prefix155}/${name100}`;

    const gz = buildDeterministicTarGz([
      { path: cjkPath, content: Buffer.from('export const ok = 1;\n', 'utf8') },
      { path: maxPath, content: Buffer.from('export const max = 1;\n', 'utf8') },
    ]);
    const parsed = parseAndValidateDeterministicTarGz(gz);
    expect(parsed.files.map((f) => f.path)).toContain(cjkPath);
    expect(parsed.files.map((f) => f.path)).toContain(maxPath);
  });

  it('rejects >100B single filename segments and >256B paths exceeding USTAR limits', () => {
    const longSingleSegment = `${'a'.repeat(98)}.js`; // 101 bytes
    expect(() =>
      buildDeterministicTarGz([{ path: longSingleSegment, content: Buffer.from('x') }]),
    ).toThrow(/USTAR length limits/i);

    const tooLongTotal = `${'d'.repeat(80)}/${'e'.repeat(80)}/${'f'.repeat(97)}.js`; // prefix 161 > 155
    expect(() =>
      buildDeterministicTarGz([{ path: tooLongTotal, content: Buffer.from('x') }]),
    ).toThrow(/USTAR length limits/i);
  });
});

describe('3. Gzip framing, multi-member/trailing-garbage & zip-bomb negative tests', () => {
  it('rejects non-zero FLG, non-zero MTIME, non-0x03 OS, CRC32 mismatch, ISIZE mismatch, trailing garbage, and concatenated multi-member gzip', () => {
    const validGz = buildDeterministicTarGz([{ path: 'index.html', content: Buffer.from('<html/>') }]);

    // Non-zero FLG (FNAME bit)
    const badFlg = Buffer.from(validGz);
    badFlg[3] = 0x08;
    expect(() => parseAndValidateDeterministicTarGz(badFlg)).toThrow(/FLG/i);

    // Non-zero MTIME
    const badMtime = Buffer.from(validGz);
    badMtime[4] = 0x01;
    expect(() => parseAndValidateDeterministicTarGz(badMtime)).toThrow(/MTIME/i);

    // Non-0x03 OS (e.g. NTFS 0x0b)
    const badOs = Buffer.from(validGz);
    badOs[9] = 0x0b;
    expect(() => parseAndValidateDeterministicTarGz(badOs)).toThrow(/OS byte/i);

    // Corrupted CRC32
    const badCrc = Buffer.from(validGz);
    badCrc[badCrc.byteLength - 8] = badCrc[badCrc.byteLength - 8]! ^ 0xff;
    expect(() => parseAndValidateDeterministicTarGz(badCrc)).toThrow(/CRC32/i);

    // Corrupted ISIZE
    const badIsize = Buffer.from(validGz);
    badIsize[badIsize.byteLength - 4] = badIsize[badIsize.byteLength - 4]! ^ 0x01;
    expect(() => parseAndValidateDeterministicTarGz(badIsize)).toThrow(/ISIZE/i);

    // Trailing non-gzip garbage appended after valid gzip stream
    const trailingGarbage = Buffer.concat([validGz, Buffer.from('GARBAGE!')]);
    expect(() => parseAndValidateDeterministicTarGz(trailingGarbage)).toThrow(/trailing garbage|concatenated/i);

    // Concatenated second gzip member with non-zero MTIME/OS
    const member2 = zlib.gzipSync(Buffer.from('second member'), { level: 9 });
    member2[4] = 0x55;
    member2[9] = 0x00;
    const multiMember = Buffer.concat([validGz, member2]);
    expect(() => parseAndValidateDeterministicTarGz(multiMember)).toThrow(/trailing garbage|concatenated/i);
  });

  it('rejects zip-bombs exceeding maxUncompressedBytes, invalid caps, oversized archive files, and oversized .sha256 files before full read', () => {
    // 256 KiB of repeated zeroes compresses to ~500 bytes — classic zip-bomb test against a 16 KiB cap
    const compressiblePayload = Buffer.alloc(256 * 1024, 0x41);
    const bombGz = buildDeterministicTarGz([{ path: 'bomb.txt', content: compressiblePayload }]);
    expect(bombGz.byteLength).toBeLessThan(8 * 1024);
    expect(() => parseAndValidateDeterministicTarGz(bombGz, 16 * 1024)).toThrow(/safety cap|inflate/i);
    expect(() => parseAndValidateDeterministicTarGz(bombGz, 0)).toThrow(/maxUncompressedBytes/i);
    expect(() => parseAndValidateDeterministicTarGz(bombGz, -10)).toThrow(/maxUncompressedBytes/i);
    expect(() => parseAndValidateDeterministicTarGz(bombGz, Number.NaN)).toThrow(/maxUncompressedBytes/i);

    const tmpDir = makeTempDir('nightcodex-pack-caps-');
    try {
      const archivePath = path.join(tmpDir, 'huge.tar.gz');
      const shaPath = `${archivePath}.sha256`;
      fs.writeFileSync(archivePath, Buffer.alloc(2048, 0x1f));
      fs.writeFileSync(shaPath, `${'a'.repeat(5000)}\n`, 'utf8');

      const res = verifyReleaseArchive({
        archivePath,
        sha256FilePath: shaPath,
        maxUncompressedBytes: 1024,
      });
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => /exceeds safety size cap/i.test(e))).toBe(true);
      expect(res.errors.some((e) => /outside allowed bounds/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('4. Strict POSIX USTAR header, payload padding, EOF & directory-table negative tests', () => {
  const payload = Buffer.from('hello');
  const paddedPayload = Buffer.concat([payload, Buffer.alloc(512 - payload.byteLength, 0)]);
  const eofBlocks = Buffer.alloc(1024, 0);

  it('rejects GNU magic, wrong version, empty name with prefix, non-zero metadata/padding, unsafe mode, and symlink/hardlink typeflags', () => {
    const cases: ReadonlyArray<{ readonly label: string; readonly header: Buffer; readonly re: RegExp }> = [
      {
        label: 'GNU magic',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, magic: 'ustar ', version: ' \0' }),
        re: /magic/i,
      },
      {
        label: 'wrong version',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, version: '01' }),
        re: /version/i,
      },
      {
        label: 'empty name + non-empty prefix',
        header: makeRawTarHeader({ name: '', prefix: 'assets', size: payload.byteLength }),
        re: /empty "name"/i,
      },
      {
        label: 'non-zero mtime',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, mtime: 1700000000 }),
        re: /non-zero mtime/i,
      },
      {
        label: 'non-zero uid',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, uid: 1000 }),
        re: /uid\/gid/i,
      },
      {
        label: 'non-zero gid',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, gid: 1000 }),
        re: /uid\/gid/i,
      },
      {
        label: 'unsafe setuid mode 0o4777',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, mode: 0o4777 }),
        re: /non-deterministic mode/i,
      },
      {
        label: 'zero mode 0o0000',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, mode: 0o0000 }),
        re: /non-deterministic mode/i,
      },
      {
        label: 'symlink typeflag 2',
        header: makeRawTarHeader({ name: 'a.txt', size: 0, typeflag: '2', linkname: '/etc/passwd' }),
        re: /forbidden tar typeflag/i,
      },
      {
        label: 'hardlink typeflag 1',
        header: makeRawTarHeader({ name: 'a.txt', size: 0, typeflag: '1', linkname: 'b.txt' }),
        re: /forbidden tar typeflag/i,
      },
      {
        label: 'non-zero uname',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, uname: 'root' }),
        re: /uname/i,
      },
      {
        label: 'non-zero header tail padding',
        header: makeRawTarHeader({ name: 'a.txt', size: payload.byteLength, padByte: 0x01 }),
        re: /padding/i,
      },
      {
        label: 'traversal path ..',
        header: makeRawTarHeader({ name: '../evil.js', size: payload.byteLength }),
        re: /traversal/i,
      },
      {
        label: 'absolute path /etc/a',
        header: makeRawTarHeader({ name: '/etc/a', size: payload.byteLength }),
        re: /absolute/i,
      },
      {
        label: '0-byte regular file',
        header: makeRawTarHeader({ name: 'empty.js', size: 0 }),
        re: /Zero-byte/i,
      },
    ];

    for (const tc of cases) {
      const hasBody = tc.label !== '0-byte regular file' && tc.label !== 'symlink typeflag 2' && tc.label !== 'hardlink typeflag 1';
      const tar = Buffer.concat(hasBody ? [tc.header, paddedPayload, eofBlocks] : [tc.header, eofBlocks]);
      expect(() => parseAndValidateDeterministicTarGz(gzipDeterministicRaw(tar)), tc.label).toThrow(tc.re);
    }
  });

  it('rejects non-zero payload padding, trailing non-zero EOF blocks, truncated EOF, unsorted entries, dir-after-file, file/dir collisions, and phantom directories', () => {
    const fileHeader = makeRawTarHeader({ name: 'a.txt', size: payload.byteLength });

    // Non-zero payload padding byte
    const dirtyPad = Buffer.from(paddedPayload);
    dirtyPad[payload.byteLength] = 0x7f;
    expect(() =>
      parseAndValidateDeterministicTarGz(gzipDeterministicRaw(Buffer.concat([fileHeader, dirtyPad, eofBlocks]))),
    ).toThrow(/Non-zero padding byte/i);

    // Trailing non-zero block after EOF zero block
    const trailingBlock = Buffer.alloc(512, 0x22);
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(Buffer.concat([fileHeader, paddedPayload, Buffer.alloc(512, 0), trailingBlock])),
      ),
    ).toThrow(/Non-zero trailing data/i);

    // Truncated EOF (only 1 zero block instead of 2)
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(Buffer.concat([fileHeader, paddedPayload, Buffer.alloc(512, 0)])),
      ),
    ).toThrow(/Truncated tar end-of-archive/i);

    // Unsorted file entries (b.txt before a.txt)
    const fileB = makeRawTarHeader({ name: 'b.txt', size: payload.byteLength });
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(Buffer.concat([fileB, paddedPayload, fileHeader, paddedPayload, eofBlocks])),
      ),
    ).toThrow(/not strictly ASCII-sorted/i);

    // Directory entry appearing after file entry
    const dirHeader = makeRawTarHeader({ name: 'assets/', typeflag: '5', mode: 0o755, size: 0 });
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(Buffer.concat([fileHeader, paddedPayload, dirHeader, eofBlocks])),
      ),
    ).toThrow(/appeared after regular file/i);

    // Non-empty file/dir collision: assets/x.js/ (dir with child) + assets/x.js (file) must fail BOTH builder & parser
    expect(() =>
      buildDeterministicTarGz([
        { path: 'assets/x.js', content: Buffer.from('file') },
        { path: 'assets/x.js/child.js', content: Buffer.from('child') },
      ]),
    ).toThrow(/collision/i);
    // Case-insensitive file/dir collision: Assets (file) + assets/a.js (file under dir assets/)
    expect(() =>
      buildDeterministicTarGz([
        { path: 'Assets', content: Buffer.from('file') },
        { path: 'assets/a.js', content: Buffer.from('child') },
      ]),
    ).toThrow(/collision/i);
    // Case-insensitive dir/dir collision: Assets/a.js + assets/b.js
    expect(() =>
      buildDeterministicTarGz([
        { path: 'Assets/a.js', content: Buffer.from('1') },
        { path: 'assets/b.js', content: Buffer.from('2') },
      ]),
    ).toThrow(/collision/i);

    // Raw hand-crafted tar parser checks for non-empty file/dir collision & case-insensitive file/dir collision
    const dirAssets = makeRawTarHeader({ name: 'assets/', typeflag: '5', mode: 0o755, size: 0 });
    const dirCollision = makeRawTarHeader({ name: 'assets/x.js/', typeflag: '5', mode: 0o755, size: 0 });
    const fileCollision = makeRawTarHeader({ name: 'assets/x.js', size: payload.byteLength });
    const fileChild = makeRawTarHeader({ name: 'assets/x.js/child.js', size: payload.byteLength });
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(
          Buffer.concat([dirAssets, dirCollision, fileCollision, paddedPayload, fileChild, paddedPayload, eofBlocks]),
        ),
      ),
    ).toThrow(/collision|colliding/i);

    const fileCapAssets = makeRawTarHeader({ name: 'Assets', size: payload.byteLength });
    const fileUnderAssets = makeRawTarHeader({ name: 'assets/a.js', size: payload.byteLength });
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(
          Buffer.concat([dirAssets, fileCapAssets, paddedPayload, fileUnderAssets, paddedPayload, eofBlocks]),
        ),
      ),
    ).toThrow(/Case-insensitive/i);

    const dirCapAssets = makeRawTarHeader({ name: 'Assets/', typeflag: '5', mode: 0o755, size: 0 });
    const fileCapA = makeRawTarHeader({ name: 'Assets/a.js', size: payload.byteLength });
    const fileLowB = makeRawTarHeader({ name: 'assets/b.js', size: payload.byteLength });
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(
          Buffer.concat([dirCapAssets, dirAssets, fileCapA, paddedPayload, fileLowB, paddedPayload, eofBlocks]),
        ),
      ),
    ).toThrow(/Case-insensitive/i);

    // Phantom directory not backing any file
    const phantomDir = makeRawTarHeader({ name: 'phantom/', typeflag: '5', mode: 0o755, size: 0 });
    expect(() =>
      parseAndValidateDeterministicTarGz(
        gzipDeterministicRaw(Buffer.concat([phantomDir, fileHeader, paddedPayload, eofBlocks])),
      ),
    ).toThrow(/directory table mismatch/i);
  });
});

describe('5. Manifest, budget, HTML/manifest parity, sourcemap & offline URL negative tests', () => {
  it('passes verification on a valid synthetic release archive and rejects forged totals, forged gzip/kind, corrupt manifest, missing/extra files, over-budget payload, sourcemaps, external URLs, and missing Phaser license', () => {
    const tmpDir = makeTempDir('nightcodex-pack-verify-');
    try {
      // Baseline valid archive MUST pass
      const validEntries = createSyntheticReleaseFiles();
      const validGz = buildDeterministicTarGz(validEntries);
      const validPaths = writeArchiveWithSha256(tmpDir, 'valid.tar.gz', validGz);
      const validReport = verifyReleaseArchive(validPaths);
      expect(validReport.ok, validReport.errors.join('\n')).toBe(true);
      expect(validReport.budgetsOk).toBe(true);
      expect(validReport.packageName).toBe('nightcodex');

      // Case 1: forged empty totals: {} (prevents undefined > limit budget bypass)
      const emptyTotalsGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          manifestMutator: (m) => ({ ...m, totals: {} }),
        }),
      );
      const emptyTotalsRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'empty-totals.tar.gz', emptyTotalsGz));
      expect(emptyTotalsRes.ok).toBe(false);
      expect(emptyTotalsRes.errors.some((e) => /totals\.fileCount/i.test(e))).toBe(true);

      // Case 2: forged tiny totals.jsRawBytes and forged gzipBytes/decimalKb/kind
      const forgedTotalsGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          manifestMutator: (m) => ({
            ...m,
            files: m.files.map((f, idx) =>
              idx === 0 ? { ...f, gzipBytes: 1, decimalKb: 0, kind: 'other' } : f,
            ),
            totals: { ...m.totals, jsRawBytes: 1, jsGzipBytes: 1 },
          }),
        }),
      );
      const forgedTotalsRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'forged-totals.tar.gz', forgedTotalsGz));
      expect(forgedTotalsRes.ok).toBe(false);
      // Even though real files are under budget, manifest integrity failed so budgetsOk MUST be false
      expect(forgedTotalsRes.budgetsOk).toBe(false);
      expect(forgedTotalsRes.errors.some((e) => /Gzip9 byte size mismatch/i.test(e))).toBe(true);
      expect(forgedTotalsRes.errors.some((e) => /decimalKb mismatch/i.test(e))).toBe(true);
      expect(forgedTotalsRes.errors.some((e) => /totals\.jsRawBytes mismatch/i.test(e))).toBe(true);

      // Case 3: files: [null]
      const nullFilesGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          manifestMutator: (m) => ({ ...m, files: [null] }),
        }),
      );
      const nullFilesRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'null-files.tar.gz', nullFilesGz));
      expect(nullFilesRes.ok).toBe(false);
      expect(nullFilesRes.errors.some((e) => /files\[0\] must be a plain object/i.test(e))).toBe(true);

      // Case 4: unsorted files[] & duplicate files[]
      const unsortedFilesGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          manifestMutator: (m) => ({ ...m, files: [...m.files].reverse() }),
        }),
      );
      const unsortedFilesRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'unsorted.tar.gz', unsortedFilesGz));
      expect(unsortedFilesRes.ok).toBe(false);
      expect(unsortedFilesRes.errors.some((e) => /not strictly ASCII-sorted/i.test(e))).toBe(true);

      // Case 5: untracked file inside archive not listed in build-manifest.json
      const untrackedEntries = [
        ...validEntries,
        { path: 'assets/sneaky.txt', content: Buffer.from('untracked', 'utf8') },
      ];
      const untrackedRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'untracked.tar.gz', buildDeterministicTarGz(untrackedEntries)),
      );
      expect(untrackedRes.ok).toBe(false);
      expect(untrackedRes.errors.some((e) => /Untracked file/i.test(e))).toBe(true);

      // Case 6: forbidden .map sourcemap in archive
      const mapGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          extraFiles: [{ path: 'assets/index-AAA11111.js.map', content: Buffer.from('{"version":3}\n', 'utf8') }],
        }),
      );
      const mapRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'sourcemap.tar.gz', mapGz));
      expect(mapRes.ok).toBe(false);
      expect(mapRes.errors.some((e) => /sourcemap/i.test(e))).toBe(true);

      // Case 7: disallowed external URL (https, wss, CSS protocol-relative)
      const extUrlGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          extraFiles: [
            {
              path: 'assets/audio-synth-AAA11111.js',
              content: Buffer.from('export const api = "wss://evil.example/socket";\n', 'utf8'),
            },
            {
              path: 'assets/index-CCC11111.css',
              content: Buffer.from('@import"//cdn.example/min.css";\nbody { background: url(//cdn.example/bg.png); }\n', 'utf8'),
            },
          ],
        }),
      );
      const extUrlRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'ext-url.tar.gz', extUrlGz));
      expect(extUrlRes.ok).toBe(false);
      expect(extUrlRes.errors.some((e) => /wss:\/\/evil\.example\/socket/i.test(e))).toBe(true);
      expect(extUrlRes.errors.some((e) => /\/\/cdn\.example\/bg\.png/i.test(e))).toBe(true);
      expect(extUrlRes.errors.some((e) => /\/\/cdn\.example\/min\.css/i.test(e))).toBe(true);

      // Case 8: missing Phaser attribution in .vite/license.md
      const noPhaserGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          licenseContent: '# Licenses\n\nSome other library.\n',
        }),
      );
      const noPhaserRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'no-phaser.tar.gz', noPhaserGz));
      expect(noPhaserRes.ok).toBe(false);
      expect(noPhaserRes.errors.some((e) => /Phaser attribution/i.test(e))).toBe(true);

      // Case 9: corrupt .vite/manifest.json (dangling file reference)
      const badViteManifestGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          viteManifestMutator: (vm) => ({
            ...vm,
            '_ghost': { file: 'assets/does-not-exist.js' },
          }),
        }),
      );
      const badViteManifestRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'bad-vite-manifest.tar.gz', badViteManifestGz),
      );
      expect(badViteManifestRes.ok).toBe(false);
      expect(badViteManifestRes.errors.some((e) => /does-not-exist\.js/i.test(e))).toBe(true);

      // Case 10: over-budget JS chunk (unknown chunk > 300 kB raw)
      const hugeChunk = Buffer.from(`export const s = "${'x'.repeat(320_000)}";\n`, 'utf8');
      const overBudgetGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          extraFiles: [{ path: 'assets/unknown-chunk-BBB11111.js', content: hugeChunk }],
        }),
      );
      const overBudgetRes = verifyReleaseArchive(writeArchiveWithSha256(tmpDir, 'over-budget.tar.gz', overBudgetGz));
      expect(overBudgetRes.ok).toBe(false);
      expect(overBudgetRes.budgetsOk).toBe(false);

      // Case 11: undeclared script in archived index.html (bidirectional parity check)
      const undeclaredScriptGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          htmlContent: [
            '<!doctype html><html><head>',
            '<link rel="stylesheet" href="./assets/index-CCC11111.css">',
            '<script type="module" src="./assets/index-AAA11111.js"></script>',
            '<script type="module" src="./assets/sim-core-AAA11111.js"></script>',
            '</head><body></body></html>',
          ].join('\n'),
        }),
      );
      const undeclaredRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'undeclared-script.tar.gz', undeclaredScriptGz),
      );
      expect(undeclaredRes.ok).toBe(false);
      expect(undeclaredRes.errors.some((e) => /undeclared script/i.test(e))).toBe(true);

      // Case 12: .sha256 digest mismatch & filename mismatch
      const badShaRes = verifyReleaseArchive({
        archivePath: validPaths.archivePath,
        sha256FilePath: writeArchiveWithSha256(
          tmpDir,
          'wrong-sha.tar.gz',
          validGz,
          formatSha256FileLine('0'.repeat(64), 'other-name.tar.gz'),
        ).sha256FilePath,
      });
      expect(badShaRes.ok).toBe(false);
      expect(badShaRes.errors.some((e) => /filename mismatch/i.test(e))).toBe(true);
      expect(badShaRes.errors.some((e) => /SHA-256 mismatch/i.test(e))).toBe(true);

      // Case 13 (Pack R2 P2 #2 + R3 P2 #1/#3): data-src before src, multi-src, adjacent quoted attrs ("src= / "href=),
      // quoted value shadowing (data-note=" rel=icon", data-note=" href=...", data-note=">") must ALL be caught!
      const dataAttrBypassGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          htmlContent: [
            '<!doctype html><html><head>',
            '<link data-rel="icon" rel="stylesheet" href="data:text/css,body{}">',
            '<link rel="stylesheet" data-href="./assets/index-CCC11111.css" href="/bad.css">',
            '<script type="module" data-src="./assets/index-AAA11111.js" src="/root-break.js"></script>',
            '<script type="module" src="./assets/index-AAA11111.js" src="/second-bad.js"></script>',
            '</head><body></body></html>',
          ].join('\n'),
        }),
      );
      const dataAttrBypassRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'data-attr-bypass.tar.gz', dataAttrBypassGz),
      );
      expect(dataAttrBypassRes.ok).toBe(false);
      expect(dataAttrBypassRes.errors.some((e) => /\/root-break\.js/.test(e))).toBe(true);
      expect(dataAttrBypassRes.errors.some((e) => /\/second-bad\.js/.test(e))).toBe(true);
      expect(dataAttrBypassRes.errors.some((e) => /data: URI on non-icon/i.test(e))).toBe(true);
      expect(dataAttrBypassRes.errors.some((e) => /\/bad\.css/.test(e))).toBe(true);

      // Case 13b (Pack R3 P2 #1 Trigger A): adjacent quoted attributes without whitespace ("href= / "src=)
      const adjacentAttrGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          htmlContent: [
            '<!doctype html><html><head>',
            '<link rel="stylesheet" href="./assets/index-CCC11111.css">',
            '<link rel="stylesheet"href="//cdn.evil/pwn.css">',
            '<script type="module" src="./assets/index-AAA11111.js"></script>',
            '<script type="module"src="//cdn.evil/pwn.js"></script>',
            '</head><body></body></html>',
          ].join('\n'),
        }),
      );
      const adjacentAttrRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'adjacent-attr.tar.gz', adjacentAttrGz),
      );
      expect(adjacentAttrRes.ok).toBe(false);
      expect(adjacentAttrRes.errors.some((e) => /\/\/cdn\.evil\/pwn\.css/.test(e))).toBe(true);
      expect(adjacentAttrRes.errors.some((e) => /\/\/cdn\.evil\/pwn\.js/.test(e))).toBe(true);

      // Case 13c (Pack R3 P2 #1 Trigger B): quoted attribute value shadowing rel/href and containing ">"
      const quotedShadowGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          htmlContent: [
            '<!doctype html><html><head>',
            '<link data-note=" rel=icon" rel="stylesheet" href="data:text/css,body{}">',
            '<link data-note=" href=./assets/index-CCC11111.css >" rel="stylesheet" href="/shadow-break.css">',
            '<script type="module" src="./assets/index-AAA11111.js"></script>',
            '</head><body></body></html>',
          ].join('\n'),
        }),
      );
      const quotedShadowRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'quoted-shadow.tar.gz', quotedShadowGz),
      );
      expect(quotedShadowRes.ok).toBe(false);
      expect(quotedShadowRes.errors.some((e) => /data: URI on non-icon/i.test(e))).toBe(true);
      expect(quotedShadowRes.errors.some((e) => /\/shadow-break\.css/.test(e))).toBe(true);

      // Case 13d (Pack R4 P1 #1, P1 #2, P2 #3, P2 #4): HTML5 tokenizer bypasses, <base>, duplicate rel/href,
      // abrupt/bang/unclosed comments, unclosed tags/elements, srcset // audit, and O(N) performance on repeated comments/url(spaces)
      const html5BypassCases: ReadonlyArray<{
        readonly id: string;
        readonly extraHead?: string;
        readonly rawSuffix?: string;
        readonly expectedError: RegExp;
      }> = [
        {
          id: 'leading-eq-attr',
          extraHead: '<script =" src="//cdn.evil/pwn.js" x=""></script>',
          expectedError: /cdn\.evil\/pwn\.js/,
        },
        {
          id: 'nbsp-rawtext-close',
          extraHead: '<style>/*</style\u00a0><!--*/</style><script src="//cdn.evil/nbsp.js"></script><!-- -->',
          expectedError: /cdn\.evil\/nbsp\.js/,
        },
        {
          id: 'endtag-quoted-gt',
          extraHead: '<script></script x="><!--"><script src="//cdn.evil/endgt.js"></script> -->',
          expectedError: /cdn\.evil\/endgt\.js/,
        },
        {
          id: 'script-double-escaped',
          extraHead: '<script>/*<!-- <script>*/ "</script><!--"</script><script src="//cdn.evil/dbl.js"></script><!-- -->',
          expectedError: /cdn\.evil\/dbl\.js/,
        },
        {
          id: 'title-rcdata-comment',
          extraHead: '<title><!--</title><script src="//cdn.evil/title.js"></script><!-- -->',
          expectedError: /cdn\.evil\/title\.js/,
        },
        {
          id: 'base-tag',
          extraHead: '<base href="./">',
          expectedError: /<base>|forbidden/i,
        },
        {
          id: 'abrupt-comment-1',
          extraHead: '<!--><script src="//cdn.evil/abrupt1.js"></script>',
          expectedError: /cdn\.evil\/abrupt1\.js/,
        },
        {
          id: 'abrupt-comment-2',
          extraHead: '<!---><script src="//cdn.evil/abrupt2.js"></script>',
          expectedError: /cdn\.evil\/abrupt2\.js/,
        },
        {
          id: 'bang-comment',
          extraHead: '<!-- x --!><script src="//cdn.evil/bang.js"></script>',
          expectedError: /cdn\.evil\/bang\.js/,
        },
        {
          id: 'unclosed-comment',
          extraHead: '<!-- unclosed comment',
          expectedError: /unclosed HTML comment/i,
        },
        {
          id: 'unclosed-script-endtag',
          rawSuffix: '<script>const x = 1;</script ',
          expectedError: /unclosed <script>/i,
        },
        {
          id: 'unclosed-start-tag-quote',
          rawSuffix: '<div data-x="unclosed',
          expectedError: /unclosed <div>/i,
        },
        {
          id: 'dup-link-rel',
          extraHead: '<link rel="icon" rel="shortcut" href="./assets/index-CCC11111.css">',
          expectedError: /duplicate rel/i,
        },
        {
          id: 'dup-link-href',
          extraHead: '<link rel="icon" href="data:image/png;base64,AA" href="./assets/index-CCC11111.css">',
          expectedError: /duplicate href/i,
        },
        {
          id: 'srcset-proto-rel',
          extraHead: '<img srcset="data:image/png;base64,AA 1x, //cdn.evil/x.png 2x">',
          expectedError: /\/\/cdn\.evil\/x\.png/,
        },
      ];
      for (const tc of html5BypassCases) {
        const htmlDoc =
          tc.rawSuffix !== undefined
            ? [
                '<!doctype html><html><head>',
                '<link rel="stylesheet" href="./assets/index-CCC11111.css">',
                '<script type="module" src="./assets/index-AAA11111.js"></script>',
                '</head><body>',
                tc.rawSuffix,
              ].join('\n')
            : [
                '<!doctype html><html><head>',
                '<link rel="stylesheet" href="./assets/index-CCC11111.css">',
                '<script type="module" src="./assets/index-AAA11111.js"></script>',
                tc.extraHead ?? '',
                '</head><body></body></html>',
              ].join('\n');
        const bypassGz = buildDeterministicTarGz(
          createSyntheticReleaseFiles({ htmlContent: htmlDoc }),
        );
        const bypassRes = verifyReleaseArchive(
          writeArchiveWithSha256(tmpDir, `html5-${tc.id}.tar.gz`, bypassGz),
        );
        expect(bypassRes.ok, `html5 case ${tc.id} should fail`).toBe(false);
        expect(
          bypassRes.errors.some((e) => tc.expectedError.test(e)),
          `html5 case ${tc.id} errors: ${bypassRes.errors.join('; ')}`,
        ).toBe(true);
      }

      // Linear O(N) performance guard against quadratic comment scan & CSS url(spaces) ReDoS (Pack R4 P2 #3)
      const perfStart = Date.now();
      const linearStressGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          htmlContent: [
            '<!doctype html><html><head>',
            '<!---->'.repeat(4000),
            '<link rel="stylesheet" href="./assets/index-CCC11111.css">',
            '<script type="module" src="./assets/index-AAA11111.js"></script>',
            '</head><body></body></html>',
          ].join('\n'),
          extraFiles: [
            {
              path: 'assets/index-CCC11111.css',
              content: Buffer.from(`body { background: url(${' '.repeat(25_000)}x); }\n`, 'utf8'),
            },
          ],
        }),
      );
      const linearStressRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'linear-stress.tar.gz', linearStressGz),
      );
      expect(linearStressRes.ok, linearStressRes.errors.join('\n')).toBe(true);
      expect(Date.now() - perfStart).toBeLessThan(3000);

      // Case 14 (Pack R2 P2 #3a): over-budget chunk with forged tiny manifest sizes must set budgetsOk=false AND report budget violation
      const forgedOverBudgetGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          extraFiles: [{ path: 'assets/unknown-chunk-BBB11111.js', content: hugeChunk }],
          manifestMutator: (m) => ({
            ...m,
            files: m.files.map((f) =>
              f.path === 'assets/unknown-chunk-BBB11111.js'
                ? { ...f, rawBytes: 100, decimalKb: 0.1, gzipBytes: 50, gzipDecimalKb: 0.05 }
                : f,
            ),
            totals: { ...m.totals, jsRawBytes: 1000, jsGzipBytes: 500 },
          }),
        }),
      );
      const forgedOverBudgetRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpDir, 'forged-over-budget.tar.gz', forgedOverBudgetGz),
      );
      expect(forgedOverBudgetRes.ok).toBe(false);
      expect(forgedOverBudgetRes.budgetsOk).toBe(false);
      expect(
        forgedOverBudgetRes.errors.some((e) => /unknown-chunk/i.test(e) && /budget|ceiling|exceeds/i.test(e)),
      ).toBe(true);

      // Case 15 (Pack R3 P2 #2): independently guard every single required manifest schema field
      const schemaMutationCases: ReadonlyArray<{
        readonly id: string;
        readonly mutate: (m: BuildManifest) => Record<string, unknown>;
        readonly expectedError: RegExp;
      }> = [
        { id: 'viteVersion', mutate: (m) => ({ ...m, viteVersion: '' }), expectedError: /viteVersion/i },
        { id: 'phaserVersion', mutate: (m) => ({ ...m, phaserVersion: 123 }), expectedError: /phaserVersion/i },
        { id: 'base', mutate: (m) => ({ ...m, base: '/bad/' }), expectedError: /base must be/i },
        { id: 'entry-null', mutate: (m) => ({ ...m, entry: null }), expectedError: /entry object/i },
        {
          id: 'entry-html',
          mutate: (m) => ({ ...m, entry: { ...m.entry, html: 'other.html' } }),
          expectedError: /entry\.html/i,
        },
        {
          id: 'entry-scripts',
          mutate: (m) => ({ ...m, entry: { ...m.entry, scripts: [] } }),
          expectedError: /entry\.scripts/i,
        },
        {
          id: 'entry-stylesheets',
          mutate: (m) => ({ ...m, entry: { ...m.entry, stylesheets: ['  '] } }),
          expectedError: /entry\.stylesheets/i,
        },
      ];
      for (const sc of schemaMutationCases) {
        const mutatedGz = buildDeterministicTarGz(
          createSyntheticReleaseFiles({ manifestMutator: sc.mutate }),
        );
        const mutatedRes = verifyReleaseArchive(
          writeArchiveWithSha256(tmpDir, `bad-schema-${sc.id}.tar.gz`, mutatedGz),
        );
        expect(mutatedRes.ok, `schema case ${sc.id} should fail`).toBe(false);
        expect(
          mutatedRes.errors.some((e) => sc.expectedError.test(e)),
          `schema case ${sc.id} errors: ${mutatedRes.errors.join('; ')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('6. CLI parsing, .sha256 parsing, filesystem/symlink guards & live E2E round-trip', () => {
  it('parses valid CLI flags and rejects mutual exclusions, bare/control-char filenames, and invalid .sha256 lines', () => {
    const def = parsePackCliArgs([], REPO_ROOT);
    expect(def.mode).toBe('pack');
    expect(def.distDir).toBe(path.join(REPO_ROOT, 'dist'));
    expect(def.outDir).toBe(path.join(REPO_ROOT, '.vite', 'release'));
    expect(def.outFile).toBeNull();

    const customOut = path.join(os.tmpdir(), 'custom-out', 'game.tar.gz');
    const packExplicit = parsePackCliArgs(['--out', customOut, '--json'], REPO_ROOT);
    expect(packExplicit.mode).toBe('pack');
    expect(packExplicit.outDir).toBeNull();
    expect(packExplicit.outFile).toBe(path.resolve(customOut));
    expect(packExplicit.json).toBe(true);

    const verifyOpts = parsePackCliArgs(['--verify', customOut, '--sha256-file', `${customOut}.sha256`], REPO_ROOT);
    expect(verifyOpts.mode).toBe('verify');
    expect(verifyOpts.verifyArchivePath).toBe(path.resolve(customOut));
    expect(verifyOpts.sha256FilePath).toBe(path.resolve(`${customOut}.sha256`));

    // Mutual exclusions & bad args
    expect(() => parsePackCliArgs(['--out-dir', 'a', '--out', 'b.tar.gz'], REPO_ROOT)).toThrow(/mutually exclusive/i);
    expect(() => parsePackCliArgs(['--verify', 'a.tar.gz', '--out-dir', 'out'], REPO_ROOT)).toThrow(/cannot be combined/i);
    expect(() => parsePackCliArgs(['--verify', 'a.tar.gz', '--dist-dir', 'dist'], REPO_ROOT)).toThrow(/cannot be combined/i);
    expect(() => parsePackCliArgs(['--sha256-file', 'a.sha256'], REPO_ROOT)).toThrow(/only valid together with --verify/i);
    expect(() => parsePackCliArgs(['--unknown'], REPO_ROOT)).toThrow(/Unknown CLI flag/i);
    expect(() => parsePackCliArgs(['positional'], REPO_ROOT)).toThrow(/Unexpected positional/i);
    expect(() => parsePackCliArgs(['--out'], REPO_ROOT)).toThrow(/requires a non-empty path/i);
    expect(() => parsePackCliArgs(['--out='], REPO_ROOT)).toThrow(/requires a non-empty path/i);

    // parseSha256FileContent strictness
    const validHex = 'a'.repeat(64);
    expect(parseSha256FileContent(`${validHex}  nightcodex-0.1.0.tar.gz\n`)).toEqual({
      sha256: validHex,
      filename: 'nightcodex-0.1.0.tar.gz',
    });
    for (const badLine of [
      '',
      `${validHex} nightcodex-0.1.0.tar.gz\n`, // single space instead of two
      `${'A'.repeat(64)}  nightcodex-0.1.0.tar.gz\n`, // uppercase hex
      `${validHex}  .\n`,
      `${validHex}  ..\n`,
      `${validHex}  dir/file.tar.gz\n`,
      `${validHex}  dir\\file.tar.gz\n`,
      `${validHex}  leadingspace.tar.gz \n`,
      `${validHex}  bad\tname.tar.gz\n`,
      `${validHex}  one.tar.gz\n${validHex}  two.tar.gz\n`,
    ]) {
      expect(parseSha256FileContent(badLine), `should reject: ${JSON.stringify(badLine)}`).toBeNull();
    }

    expect(formatPackUsage()).toContain('--verify');
    expect(formatPackUsage()).toContain('--out-dir');
  });

  it('rejects writing inside distDir, bare .tar.gz / reserved device names, directory overwrite, and symlinked distDir/targets', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-fs-');
    try {
      const distDir = path.join(tmpRoot, 'dist');
      const outDir = path.join(tmpRoot, 'out');
      writeEntriesToDir(distDir, createSyntheticReleaseFiles());

      // Writing inside distDir must be rejected
      expect(() =>
        packReleaseArchive({ distDir, outDir: path.join(distDir, 'nested'), repoRoot: REPO_ROOT }),
      ).toThrow(/inside distDir/i);

      // Bare ".tar.gz", non-.tar.gz, and Windows reserved filenames (CON, COM0, LPT0, COM¹⁻³, LPT¹⁻³) must be rejected
      expect(() =>
        packReleaseArchive({ distDir, outFile: path.join(outDir, '.tar.gz'), repoRoot: REPO_ROOT }),
      ).toThrow(/Invalid output archive filename/i);
      expect(() =>
        packReleaseArchive({ distDir, outFile: path.join(outDir, 'bad.zip'), repoRoot: REPO_ROOT }),
      ).toThrow(/Invalid output archive filename/i);
      for (const badArchiveName of [
        'CON.tar.gz',
        'COM0.tar.gz',
        'LPT0.tar.gz',
        'COM\u00b9.tar.gz',
        'LPT\u00b2.tar.gz',
      ]) {
        expect(
          () => packReleaseArchive({ distDir, outFile: path.join(outDir, badArchiveName), repoRoot: REPO_ROOT }),
          badArchiveName,
        ).toThrow(/Invalid output archive filename/i);
      }

      // Overwriting an existing directory at target archive path must be rejected
      const collidingDir = path.join(outDir, 'nightcodex-0.1.0.tar.gz');
      fs.mkdirSync(collidingDir, { recursive: true });
      expect(() => packReleaseArchive({ distDir, outDir, repoRoot: REPO_ROOT })).toThrow(
        /symlink or non-regular/i,
      );
      fs.rmSync(collidingDir, { recursive: true, force: true });

      // Symlinked distDir, junctioned outDir pointing into distDir, colliding sha256 dir/junction,
      // and symlinked archive/sha256 targets in both packReleaseArchive & verifyReleaseArchive
      const linkedDist = path.join(tmpRoot, 'dist-link');
      let symlinkSupported = true;
      try {
        fs.symlinkSync(distDir, linkedDist, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        symlinkSupported = false;
      }
      expect(symlinkSupported).toBe(true);
      expect(() => packReleaseArchive({ distDir: linkedDist, outDir, repoRoot: REPO_ROOT })).toThrow(
        /not symlink/i,
      );

      // Junctioned outDir ancestor redirecting into distDir must be rejected
      const linkedOutIntoDist = path.join(tmpRoot, 'out-link-to-dist');
      fs.symlinkSync(distDir, linkedOutIntoDist, process.platform === 'win32' ? 'junction' : 'dir');
      expect(() =>
        packReleaseArchive({ distDir, outDir: path.join(linkedOutIntoDist, 'sub'), repoRoot: REPO_ROOT }),
      ).toThrow(/inside distDir|Refusing unsafe/i);

      // Colliding directory at sha256FilePath must be rejected by packReleaseArchive
      const collidingShaDir = path.join(outDir, 'nightcodex-0.1.0.tar.gz.sha256');
      fs.mkdirSync(collidingShaDir, { recursive: true });
      expect(() => packReleaseArchive({ distDir, outDir, repoRoot: REPO_ROOT })).toThrow(
        /symlink or non-regular/i,
      );
      fs.rmSync(collidingShaDir, { recursive: true, force: true });

      // Clean pack of synthetic distDir succeeds & formats human report cleanly
      const packed = packReleaseArchive({ distDir, outDir, repoRoot: REPO_ROOT });
      expect(packed.ok).toBe(true);
      expect(formatPackHumanReport(packed)).toContain('PASS');
      const verified = verifyReleaseArchive({ archivePath: packed.archivePath });
      expect(verified.ok, verified.errors.join('\n')).toBe(true);
      expect(formatPackHumanReport(verified)).toContain('PASS');

      // verifyReleaseArchive must reject directory/junction at archivePath or sha256FilePath
      const verifyDirArchive = verifyReleaseArchive({ archivePath: distDir });
      expect(verifyDirArchive.ok).toBe(false);
      expect(verifyDirArchive.errors.some((e) => /regular file/i.test(e))).toBe(true);

      const verifyJunctionArchive = verifyReleaseArchive({ archivePath: linkedDist });
      expect(verifyJunctionArchive.ok).toBe(false);
      expect(verifyJunctionArchive.errors.some((e) => /regular file/i.test(e))).toBe(true);

      const verifyJunctionSha = verifyReleaseArchive({
        archivePath: packed.archivePath,
        sha256FilePath: linkedDist,
      });
      expect(verifyJunctionSha.ok).toBe(false);
      expect(verifyJunctionSha.errors.some((e) => /regular file/i.test(e))).toBe(true);

      // File symlinks (skip ONLY on Windows EPERM/EACCES lacking symlink privilege; rethrow any other error)
      const linkedArchiveFile = path.join(outDir, 'linked-archive.tar.gz');
      let fileSymlinkAllowed = true;
      try {
        fs.symlinkSync(packed.archivePath, linkedArchiveFile, 'file');
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
          fileSymlinkAllowed = false;
        } else {
          throw err;
        }
      }
      if (fileSymlinkAllowed) {
        expect(() =>
          packReleaseArchive({ distDir, outFile: linkedArchiveFile, repoRoot: REPO_ROOT }),
        ).toThrow(/symlink or non-regular/i);
        const verifyFileSymArchive = verifyReleaseArchive({ archivePath: linkedArchiveFile });
        expect(verifyFileSymArchive.ok).toBe(false);
        expect(verifyFileSymArchive.errors.some((e) => /regular file/i.test(e))).toBe(true);

        const linkedShaFile = path.join(outDir, 'linked-archive.sha256');
        fs.symlinkSync(packed.sha256FilePath, linkedShaFile, 'file');
        const verifyFileSymSha = verifyReleaseArchive({
          archivePath: packed.archivePath,
          sha256FilePath: linkedShaFile,
        });
        expect(verifyFileSymSha.ok).toBe(false);
        expect(verifyFileSymSha.errors.some((e) => /regular file/i.test(e))).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('runs CLI --help (exit 0), structured --json error on failure (exit 1), and full E2E real build -> pack -> cross-run bit-identical SHA-256 -> verify', async () => {
    // 1. CLI --help exits 0 cleanly
    const helpRes = spawnSync(process.execPath, ['--import', TS_LOADER_SPEC, PACK_CLI_PATH, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain('Usage:');
    expect(stripNodeExperimentalWarnings(helpRes.stderr)).toBe('');

    // 2. CLI --json failure emits structured JSON to stdout with exit code 1
    const jsonErrRes = spawnSync(
      process.execPath,
      ['--import', TS_LOADER_SPEC, PACK_CLI_PATH, '--unknown-flag', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(jsonErrRes.status).toBe(1);
    const parsedErr = JSON.parse(jsonErrRes.stdout) as { ok: boolean; error: string; errors: string[] };
    expect(parsedErr.ok).toBe(false);
    expect(parsedErr.error).toMatch(/Unknown CLI flag/i);
    expect(parsedErr.errors).toEqual([parsedErr.error]);

    // 3. Real E2E against a clean Vite production build in an isolated temp dir
    const tmpRoot = makeTempDir('nightcodex-pack-e2e-');
    try {
      const distDir = path.join(tmpRoot, 'dist');
      const outDir1 = path.join(tmpRoot, 'out1');
      const outDir2 = path.join(tmpRoot, 'out2');

      const buildReport = await runReleaseBuild(
        {
          outDir: distDir,
          verifyReproducible: false,
          json: false,
          help: false,
        },
        REPO_ROOT,
      );
      expect(buildReport.ok, buildReport.diffSummary.join('\n')).toBe(true);

      const pack1 = packReleaseArchive({ distDir, outDir: outDir1, repoRoot: REPO_ROOT });
      const pack2 = packReleaseArchive({ distDir, outDir: outDir2, repoRoot: REPO_ROOT });
      expect(pack1.ok).toBe(true);
      expect(pack2.ok).toBe(true);
      expect(pack1.archiveSha256).toBe(pack2.archiveSha256);
      expect(pack1.archiveBytes).toBe(pack2.archiveBytes);
      expect(fs.readFileSync(pack1.archivePath).equals(fs.readFileSync(pack2.archivePath))).toBe(true);

      // Verify via CLI subprocess in --json mode
      const cliVerify = spawnSync(
        process.execPath,
        ['--import', TS_LOADER_SPEC, PACK_CLI_PATH, '--verify', pack1.archivePath, '--json'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(cliVerify.status, cliVerify.stderr).toBe(0);
      const cliReport = JSON.parse(cliVerify.stdout) as { ok: boolean; budgetsOk: boolean; archiveSha256: string };
      expect(cliReport.ok).toBe(true);
      expect(cliReport.budgetsOk).toBe(true);
      expect(cliReport.archiveSha256).toBe(pack1.archiveSha256);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('7. Deep Audit Commit 7 regressions (P1 #4 entry parity, P1 #5 perf, P1 #6 rollback & defaultFilename)', () => {
  it('P1 #4: rejects build-manifest.json with forged/missing/mismatched entry.scripts or entry.stylesheets in BOTH packReleaseArchive and verifyReleaseArchive', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-entry-');
    try {
      // Mutate entry.scripts & entry.stylesheets while keeping files[]/totals/aggregateSha256 completely valid
      const missingEntryFiles = createSyntheticReleaseFiles({
        manifestMutator: (m) => ({
          ...m,
          entry: {
            html: 'index.html',
            scripts: ['./assets/missing-entry.js'],
            stylesheets: ['./assets/missing-entry.css'],
          },
        }),
      });
      const distMissing = path.join(tmpRoot, 'dist-missing');
      writeEntriesToDir(distMissing, missingEntryFiles);
      expect(() =>
        packReleaseArchive({ distDir: distMissing, outDir: path.join(tmpRoot, 'out1'), repoRoot: REPO_ROOT }),
      ).toThrow(/entry\.scripts|entry\.stylesheets/i);

      const missingVerify = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'missing-entry.tar.gz', buildDeterministicTarGz(missingEntryFiles)),
      );
      expect(missingVerify.ok).toBe(false);
      expect(missingVerify.budgetsOk).toBe(false);
      expect(missingVerify.errors.some((e) => /entry\.scripts/i.test(e))).toBe(true);
      expect(missingVerify.errors.some((e) => /entry\.stylesheets/i.test(e))).toBe(true);

      // Existing non-entry JS file listed in entry.scripts (wrong entry, valid file) & duplicate entry
      const wrongEntryFiles = createSyntheticReleaseFiles({
        manifestMutator: (m) => ({
          ...m,
          entry: {
            html: 'index.html',
            scripts: ['./assets/sim-core-AAA11111.js', './assets/sim-core-AAA11111.js'],
            stylesheets: ['./assets/index-AAA11111.js'],
          },
        }),
      });
      const wrongVerify = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'wrong-entry.tar.gz', buildDeterministicTarGz(wrongEntryFiles)),
      );
      expect(wrongVerify.ok).toBe(false);
      expect(wrongVerify.errors.some((e) => /duplicate/i.test(e) && /entry\.scripts/i.test(e))).toBe(true);
      expect(wrongVerify.errors.some((e) => /entry\.stylesheets/i.test(e))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('P1 #5: packReleaseArchive avoids redundant inflateRawSync and duplicate per-file gzipSync passes', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-perf-');
    const gzipSpy = vi.spyOn(zlib, 'gzipSync');
    const inflateSpy = vi.spyOn(zlib, 'inflateRawSync');
    try {
      const entries = createSyntheticReleaseFiles();
      const distDir = path.join(tmpRoot, 'dist');
      const outDir = path.join(tmpRoot, 'out');
      writeEntriesToDir(distDir, entries);
      gzipSpy.mockClear();
      inflateSpy.mockClear();

      const packed = packReleaseArchive({ distDir, outDir, repoRoot: REPO_ROOT });
      expect(packed.ok).toBe(true);
      expect(inflateSpy.mock.calls.length).toBeLessThanOrEqual(1);
      expect(gzipSpy.mock.calls.length).toBeLessThanOrEqual(entries.length + 1);
    } finally {
      gzipSpy.mockRestore();
      inflateSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('P1 #6: rolls back archivePath on .sha256 rename failure (existing & fresh targets) and validates defaultFilename against Windows reserved device names', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-rollback-');
    try {
      // 1. Default filename derived from Windows reserved device packageName ("con.app") must fail before creating outDir
      const reservedDist = path.join(tmpRoot, 'dist-reserved');
      const reservedOut = path.join(tmpRoot, 'out-reserved');
      writeEntriesToDir(
        reservedDist,
        createSyntheticReleaseFiles({
          manifestMutator: (m) => ({ ...m, packageName: 'con.app' }),
        }),
      );
      expect(() =>
        packReleaseArchive({ distDir: reservedDist, outDir: reservedOut, repoRoot: REPO_ROOT }),
      ).toThrow(/Invalid output archive filename/i);
      expect(fs.existsSync(reservedOut)).toBe(false);

      // 2. Existing-target pair rollback when .sha256 rename throws EPERM
      const distDir = path.join(tmpRoot, 'dist');
      const existingOut = path.join(tmpRoot, 'out-existing');
      writeEntriesToDir(distDir, createSyntheticReleaseFiles());

      fs.mkdirSync(existingOut, { recursive: true });
      const existingArchive = path.join(existingOut, 'nightcodex-0.1.0.tar.gz');
      const existingSha = `${existingArchive}.sha256`;
      const sentinelArchiveBytes = Buffer.from('OLD-ARCHIVE-BYTES-SENTINEL', 'utf8');
      const sentinelShaText = `${'f'.repeat(64)}  nightcodex-0.1.0.tar.gz\n`;
      fs.writeFileSync(existingArchive, sentinelArchiveBytes);
      fs.writeFileSync(existingSha, sentinelShaText, 'utf8');

      const origRename = fs.renameSync.bind(fs);
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
        if (String(newPath).endsWith('.sha256')) {
          const err = new Error('Simulated EPERM on sha256 rename') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        }
        return origRename(oldPath, newPath);
      });
      try {
        expect(() =>
          packReleaseArchive({ distDir, outDir: existingOut, repoRoot: REPO_ROOT }),
        ).toThrow(/Simulated EPERM/i);
      } finally {
        renameSpy.mockRestore();
      }
      expect(fs.readFileSync(existingArchive).equals(sentinelArchiveBytes)).toBe(true);
      expect(fs.readFileSync(existingSha, 'utf8')).toBe(sentinelShaText);
      expect(fs.readdirSync(existingOut).filter((f) => f.startsWith('.tmp-pack-'))).toEqual([]);

      // 3. Fresh-target rollback when .sha256 rename throws EPERM leaves no orphaned archive or temp files
      const freshOut = path.join(tmpRoot, 'out-fresh');
      const freshArchive = path.join(freshOut, 'nightcodex-0.1.0.tar.gz');
      const freshSha = `${freshArchive}.sha256`;
      const renameSpy2 = vi.spyOn(fs, 'renameSync').mockImplementation((oldPath, newPath) => {
        if (String(newPath).endsWith('.sha256')) {
          const err = new Error('Simulated EPERM fresh sha256 rename') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        }
        return origRename(oldPath, newPath);
      });
      try {
        expect(() =>
          packReleaseArchive({ distDir, outDir: freshOut, repoRoot: REPO_ROOT }),
        ).toThrow(/Simulated EPERM/i);
      } finally {
        renameSpy2.mockRestore();
      }
      expect(fs.existsSync(freshArchive)).toBe(false);
      expect(fs.existsSync(freshSha)).toBe(false);
      expect(fs.readdirSync(freshOut).filter((f) => f.startsWith('.tmp-pack-'))).toEqual([]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Cross-Commit Audit P1 #1 & P1 #3: accepts valid transitive split-chunk CSS and enforces build.ts HTML5 <link>/modulepreload/root-assets parity in pack & verify', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-xcommit-');
    try {
      // P1 #1: index.html entry omits direct css[] while statically imported chunk _ui-hud declares css[]
      const transitiveEntries = createSyntheticReleaseFiles({
        viteManifestMutator: (vm) => {
          const origEntry = vm['index.html'] as Record<string, unknown>;
          const { css: _omitted, ...entryWithoutCss } = origEntry;
          const origUiHud = vm['_ui-hud'] as Record<string, unknown>;
          return {
            ...vm,
            'index.html': entryWithoutCss,
            '_ui-hud': { ...origUiHud, css: ['assets/index-CCC11111.css'] },
          };
        },
      });
      const transDist = path.join(tmpRoot, 'trans-dist');
      const transOut = path.join(tmpRoot, 'trans-out');
      writeEntriesToDir(transDist, transitiveEntries);
      const packed = packReleaseArchive({ distDir: transDist, outDir: transOut, repoRoot: REPO_ROOT });
      expect(packed.ok).toBe(true);
      const verified = verifyReleaseArchive({ archivePath: packed.archivePath });
      expect(verified.ok, verified.errors.join('\n')).toBe(true);

      // P1 #1 negative: whitespace-only css: ['   '] with no transitive CSS must FAIL closed
      const emptyCssGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          viteManifestMutator: (vm) => ({
            ...vm,
            'index.html': { ...(vm['index.html'] as Record<string, unknown>), css: ['   '] },
          }),
        }),
      );
      const emptyCssRes = verifyReleaseArchive(writeArchiveWithSha256(tmpRoot, 'empty-css.tar.gz', emptyCssGz));
      expect(emptyCssRes.ok).toBe(false);
      expect(emptyCssRes.errors.some((e) => /at least 1 CSS file/i.test(e))).toBe(true);

      // P1 #3 positive: uppercase DATA: on pure icon link is valid
      const upperDataIconGz = buildDeterministicTarGz(
        createSyntheticReleaseFiles({
          htmlContent: [
            '<!doctype html><html><head>',
            '<link rel="icon" href="DATA:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E">',
            '<link rel="stylesheet" href="./assets/index-CCC11111.css">',
            '<script type="module" src="./assets/index-AAA11111.js"></script>',
            '</head><body></body></html>',
          ].join('\n'),
        }),
      );
      const upperDataRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'upper-data.tar.gz', upperDataIconGz),
      );
      expect(upperDataRes.ok, upperDataRes.errors.join('\n')).toBe(true);

      // P1 #3 negatives: rel="shortcut" data:, NBSP rel="icon\u00a0" data:, NBSP rel="stylesheet\u00a0",
      // empty stylesheet href="", modulepreload of entry script or unimported chunk, root-absolute /assets/ on <img>
      const p13Cases: ReadonlyArray<{ readonly id: string; readonly html: string; readonly re: RegExp }> = [
        {
          id: 'shortcut-data',
          html: '<!doctype html><html><head><link rel="shortcut" href="data:text/html,evil"><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body></body></html>',
          re: /data: URI on non-icon/i,
        },
        {
          id: 'nbsp-icon-data',
          html: '<!doctype html><html><head><link rel="icon\u00a0" href="data:text/html,evil"><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body></body></html>',
          re: /data: URI on non-icon/i,
        },
        {
          id: 'nbsp-stylesheet',
          html: '<!doctype html><html><head><link rel="stylesheet\u00a0" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body></body></html>',
          re: /stylesheet/i,
        },
        {
          id: 'empty-href',
          html: '<!doctype html><html><head><link rel="stylesheet" href=""><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body></body></html>',
          re: /<link href> must start with "\.\/assets\/"/i,
        },
        {
          id: 'preload-entry-self',
          html: '<!doctype html><html><head><link rel="modulepreload" href="./assets/index-AAA11111.js"><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body></body></html>',
          re: /modulepreload/i,
        },
        {
          id: 'img-root-assets',
          html: '<!doctype html><html><head><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body><img src="/assets/logo.png"></body></html>',
          re: /\/assets\/logo\.png/,
        },
      ];
      for (const tc of p13Cases) {
        const gz = buildDeterministicTarGz(createSyntheticReleaseFiles({ htmlContent: tc.html }));
        const res = verifyReleaseArchive(writeArchiveWithSha256(tmpRoot, `p13-${tc.id}.tar.gz`, gz));
        expect(res.ok, `case ${tc.id} should fail`).toBe(false);
        expect(res.errors.some((e) => tc.re.test(e)), `case ${tc.id}: ${res.errors.join('; ')}`).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Spot-Check Audit P1 #1a, P1 #2 & P1 #5: rejects NBSP/space-padded HTML URLs, entity/imagesrcset/allowlist-%20 bypasses, and USTAR post-NUL/octal/UTF-8/XFL tampering', () => {
    const tmpRoot = makeTempDir('nightcodex-spotcheck-pack-');
    try {
      // 1. P1 #1a: NBSP & ASCII whitespace on <script src> / <link href> must be rejected (matching build.ts)
      const nbspHtml = [
        '<!doctype html><html><head>',
        '  <link rel="stylesheet" href="./assets/index-CCC11111.css\u00a0">',
        '  <script type="module" src="\u00a0./assets/index-AAA11111.js"></script>',
        '</head><body></body></html>',
      ].join('\n');
      const nbspRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'nbsp-urls.tar.gz', buildDeterministicTarGz(createSyntheticReleaseFiles({ htmlContent: nbspHtml }))),
      );
      expect(nbspRes.ok).toBe(false);
      expect(nbspRes.errors.some((e) => /<script src> must start with/i.test(e))).toBe(true);

      const asciiSpaceHtml = [
        '<!doctype html><html><head>',
        '  <link rel="stylesheet" href=" ./assets/index-CCC11111.css ">',
        '  <script type="module" src=" ./assets/index-AAA11111.js "></script>',
        '</head><body></body></html>',
      ].join('\n');
      const asciiSpaceRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'space-urls.tar.gz', buildDeterministicTarGz(createSyntheticReleaseFiles({ htmlContent: asciiSpaceHtml }))),
      );
      expect(asciiSpaceRes.ok).toBe(false);
      expect(asciiSpaceRes.errors.some((e) => /<script src> must start with/i.test(e))).toBe(true);
      expect(asciiSpaceRes.errors.some((e) => /<link href> must start with/i.test(e))).toBe(true);

      // 2. P1 #2: HTML entity URL bypass, <link imagesrcset>, and allowlist %20 truncation bypasses
      const bypassCases: ReadonlyArray<{ readonly id: string; readonly html?: string; readonly extraJs?: { readonly path: string; readonly content: string } }> = [
        {
          id: 'entity-proto-rel',
          html: '<!doctype html><html><head><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body><img src="&#x2f;&#x2f;cdn.evil/beacon.png"></body></html>',
        },
        {
          id: 'entity-https',
          html: '<!doctype html><html><head><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body><img src="&#104;ttps://cdn.evil/beacon.png"></body></html>',
        },
        {
          id: 'link-imagesrcset',
          html: '<!doctype html><html><head><link rel="preload" as="image" imagesrcset="//cdn.evil/x.png 1x"><link rel="stylesheet" href="./assets/index-CCC11111.css"><script type="module" src="./assets/index-AAA11111.js"></script></head><body></body></html>',
        },
        {
          id: 'allowlist-phaser-pct20',
          extraJs: {
            path: 'assets/vendor-phaser-AAA11111.js',
            content: '/* Phaser */\nfetch("https://phaser.io/%20track");\n',
          },
        },
        {
          id: 'allowlist-w3c-pct20',
          extraJs: {
            path: 'assets/index-AAA11111.js',
            content: 'fetch("http://www.w3.org/2000/svg%20/pwn");\n',
          },
        },
      ];
      for (const tc of bypassCases) {
        const entries = createSyntheticReleaseFiles({
          ...(tc.html !== undefined ? { htmlContent: tc.html } : {}),
          ...(tc.extraJs !== undefined
            ? {
                extraFiles: [
                  {
                    path: tc.extraJs.path,
                    content: Buffer.from(tc.extraJs.content, 'utf8'),
                  },
                ],
              }
            : {}),
        });
        const res = verifyReleaseArchive(
          writeArchiveWithSha256(tmpRoot, `bypass-${tc.id}.tar.gz`, buildDeterministicTarGz(entries)),
        );
        expect(res.ok, `bypass case ${tc.id} must be rejected`).toBe(false);
      }

      // 3. P1 #5: USTAR post-NUL garbage, non-canonical octal fields, invalid UTF-8, and gzip XFL
      const payload = Buffer.from('hello', 'utf8');
      const paddedPayload = Buffer.concat([payload, Buffer.alloc(512 - payload.byteLength, 0)]);
      const eofBlocks = Buffer.alloc(1024, 0);

      // 3a. Post-NUL garbage in prefix
      const prefixSmuggleHeader = makeRawTarHeader({ name: 'a.txt', size: payload.byteLength });
      prefixSmuggleHeader.write('SMUGGLED', 346, 'ascii');
      finalizeTarHeaderChecksum(prefixSmuggleHeader);
      expect(() =>
        parseAndValidateDeterministicTarGz(
          gzipDeterministicRaw(Buffer.concat([prefixSmuggleHeader, paddedPayload, eofBlocks])),
        ),
      ).toThrow(/NUL|non-zero/i);

      // 3b. Post-NUL garbage in name
      const nameSmuggleHeader = makeRawTarHeader({ name: 'a.txt', size: payload.byteLength });
      nameSmuggleHeader.write('JUNK', 10, 'ascii');
      finalizeTarHeaderChecksum(nameSmuggleHeader);
      expect(() =>
        parseAndValidateDeterministicTarGz(
          gzipDeterministicRaw(Buffer.concat([nameSmuggleHeader, paddedPayload, eofBlocks])),
        ),
      ).toThrow(/NUL|non-zero/i);

      // 3c. Space-only uid / non-zero-padded mode
      const spaceUidHeader = makeRawTarHeader({ name: 'a.txt', size: payload.byteLength });
      spaceUidHeader.write('       \0', 108, 8, 'ascii');
      finalizeTarHeaderChecksum(spaceUidHeader);
      expect(() =>
        parseAndValidateDeterministicTarGz(
          gzipDeterministicRaw(Buffer.concat([spaceUidHeader, paddedPayload, eofBlocks])),
        ),
      ).toThrow(/octal/i);

      const spaceModeHeader = makeRawTarHeader({ name: 'a.txt', size: payload.byteLength });
      spaceModeHeader.write(' 644\0\0\0\0', 100, 8, 'ascii');
      finalizeTarHeaderChecksum(spaceModeHeader);
      expect(() =>
        parseAndValidateDeterministicTarGz(
          gzipDeterministicRaw(Buffer.concat([spaceModeHeader, paddedPayload, eofBlocks])),
        ),
      ).toThrow(/octal/i);

      // 3d. Invalid UTF-8 bytes in name
      const badUtf8Header = makeRawTarHeader({ name: 'a.txt', size: payload.byteLength });
      badUtf8Header[0] = 0xff;
      badUtf8Header[1] = 0xfe;
      finalizeTarHeaderChecksum(badUtf8Header);
      expect(() =>
        parseAndValidateDeterministicTarGz(
          gzipDeterministicRaw(Buffer.concat([badUtf8Header, paddedPayload, eofBlocks])),
        ),
      ).toThrow(/UTF-8/i);

      // 3e. Mutated RFC 1952 gzip XFL byte (byte 8)
      const validGz = buildDeterministicTarGz([{ path: 'a.txt', content: payload }]);
      const badXflGz = Buffer.from(validGz);
      badXflGz[8] = 0xff;
      expect(() => parseAndValidateDeterministicTarGz(badXflGz)).toThrow(/XFL/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Spot-Check R2 P1 #1 & P1 #2: verifyReleaseArchive allows multi-namespace W3C SVG icons and blocks backslash/schemeless-slash external URLs', () => {
    const tmpRoot = makeTempDir('nightcodex-spotcheck-r2-pack-');
    try {
      const multiNsHtml = [
        '<!doctype html><html><head>',
        '  <link rel="icon" href="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20xmlns:xlink=%22http://www.w3.org/1999/xlink%22%3E%3CforeignObject%20xmlns=%22http://www.w3.org/1999/xhtml%22/%3E%3C/svg%3E">',
        '  <link rel="stylesheet" href="./assets/index-CCC11111.css">',
        '  <script type="module" src="./assets/index-AAA11111.js"></script>',
        '</head><body></body></html>',
      ].join('\n');
      const okMultiNs = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'multi-ns.tar.gz',
          buildDeterministicTarGz(createSyntheticReleaseFiles({ htmlContent: multiNsHtml })),
        ),
      );
      expect(okMultiNs.ok, okMultiNs.errors.join('\n')).toBe(true);

      for (const [id, imgTag] of [
        ['slash-bsol', '<img src="/\\cdn.evil/beacon.png">'],
        ['double-bsol', '<img src="\\\\cdn.evil/beacon.png">'],
        ['entity-sol-bsol', '<img src="&sol;&bsol;cdn.evil/beacon.png">'],
        ['https-bsol', '<img src="https:\\\\cdn.evil/beacon.png">'],
        ['https-noslash', '<img src="https:cdn.evil/beacon.png">'],
      ] as const) {
        const html = [
          '<!doctype html><html><head>',
          '  <link rel="stylesheet" href="./assets/index-CCC11111.css">',
          '  <script type="module" src="./assets/index-AAA11111.js"></script>',
          `</head><body>${imgTag}</body></html>`,
        ].join('\n');
        const res = verifyReleaseArchive(
          writeArchiveWithSha256(
            tmpRoot,
            `r2-bypass-${id}.tar.gz`,
            buildDeterministicTarGz(createSyntheticReleaseFiles({ htmlContent: html })),
          ),
        );
        expect(res.ok, `pack bypass case ${id} must fail`).toBe(false);
        expect(
          res.errors.some((e) => /external URL|protocol-relative/i.test(e)),
          `pack bypass ${id} errors: ${res.errors.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Post-C9b Audit P1 #1: verifyReleaseArchive blocks CSS comment/image-set bypasses, inline style entities, and <meta http-equiv="refresh"> external URLs', () => {
    const tmpRoot = makeTempDir('nightcodex-postc9b-p11-pack-');
    try {
      for (const [id, css] of [
        ['import-comment', '@import/*c*/"//cdn.evil/font.css";\nbody{margin:0}\n'],
        ['url-comment', 'body{background:url(/*c*/"//cdn.evil/bg.png");}\n'],
        ['image-set', 'body{background-image:image-set("//cdn.evil/bg.png" 1x);}\n'],
      ] as const) {
        const res = verifyReleaseArchive(
          writeArchiveWithSha256(
            tmpRoot,
            `css-${id}.tar.gz`,
            buildDeterministicTarGz(
              createSyntheticReleaseFiles({
                extraFiles: [{ path: 'assets/index-CCC11111.css', content: Buffer.from(css, 'utf8') }],
              }),
            ),
          ),
        );
        expect(res.ok, `pack CSS bypass ${id} must fail`).toBe(false);
        expect(
          res.errors.some((e) => /external URL|protocol-relative/i.test(e)),
          `pack CSS bypass ${id} errors: ${res.errors.join('\n')}`,
        ).toBe(true);
      }

      for (const [id, extraTag] of [
        ['style-https-entity', '<div style="background:url(&#104;ttps://cdn.evil/beacon.png)"></div>'],
        ['style-proto-entity', '<div style="background:url(&#x2f;&#x2f;cdn.evil/beacon.png)"></div>'],
        ['meta-refresh-proto', '<meta http-equiv="refresh" content="0;url=//cdn.evil/pwn">'],
        ['meta-refresh-entity', '<meta http-equiv="refresh" content="0;url=&#104;ttps://cdn.evil/pwn">'],
      ] as const) {
        const html = [
          '<!doctype html><html><head>',
          '  <link rel="stylesheet" href="./assets/index-CCC11111.css">',
          '  <script type="module" src="./assets/index-AAA11111.js"></script>',
          `  ${extraTag}`,
          '</head><body></body></html>',
        ].join('\n');
        const res = verifyReleaseArchive(
          writeArchiveWithSha256(
            tmpRoot,
            `html-${id}.tar.gz`,
            buildDeterministicTarGz(createSyntheticReleaseFiles({ htmlContent: html })),
          ),
        );
        expect(res.ok, `pack HTML bypass ${id} must fail`).toBe(false);
        expect(
          res.errors.some((e) => /external URL|protocol-relative/i.test(e)),
          `pack HTML bypass ${id} errors: ${res.errors.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Post-C9b R2 P1 #1 & P1 #2: verifyReleaseArchive blocks apostrophe-preceded <style>, refresh whitespace/unclosed-quote, and CSS https: bypasses', () => {
    const tmpRoot = makeTempDir('nightcodex-postc9b-r2-pack-');
    try {
      const cssBypassRes = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'r2-css-https.tar.gz',
          buildDeterministicTarGz(
            createSyntheticReleaseFiles({
              extraFiles: [
                {
                  path: 'assets/index-CCC11111.css',
                  content: Buffer.from('body{background:url("https:cdn.evil/bg.png");}\n', 'utf8'),
                },
              ],
            }),
          ),
        ),
      );
      expect(cssBypassRes.ok).toBe(false);
      expect(
        cssBypassRes.errors.some((e) => /external URL|protocol-relative/i.test(e)),
        cssBypassRes.errors.join('\n'),
      ).toBe(true);

      for (const [id, extraHead] of [
        ['apostrophe-style', '<title>Hero\'s Night</title><style>body{background:url(/*c*/"//cdn.evil/bg.png");}</style>'],
        ['refresh-space', '<meta http-equiv="refresh" content="0 //cdn.evil/pwn">'],
        ['refresh-unclosed-quote', '<meta http-equiv="refresh" content="0;url=\'//cdn.evil/pwn">'],
      ] as const) {
        const html = [
          '<!doctype html><html><head>',
          `  ${extraHead}`,
          '  <link rel="stylesheet" href="./assets/index-CCC11111.css">',
          '  <script type="module" src="./assets/index-AAA11111.js"></script>',
          '</head><body></body></html>',
        ].join('\n');
        const res = verifyReleaseArchive(
          writeArchiveWithSha256(
            tmpRoot,
            `r2-html-${id}.tar.gz`,
            buildDeterministicTarGz(createSyntheticReleaseFiles({ htmlContent: html })),
          ),
        );
        expect(res.ok, `pack R2 HTML bypass ${id} must fail`).toBe(false);
        expect(
          res.errors.some((e) => /external URL|protocol-relative/i.test(e)),
          `pack R2 HTML bypass ${id} errors: ${res.errors.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('C10 Quality Audit R1 (P1 #1, P2 #2, P2 #4): blocks unquoted CSS escapes in archive URL scan, prevents O(N^2) image-set blowup, and rejects non-canonical USTAR name/prefix splits', () => {
    const tmpRoot = makeTempDir('nightcodex-c10-quality-pack-');
    try {
      // 1. P1 #1 & R2 P1 #1: Unquoted CSS backslash escapes & quoted hex-escape+newline continuations in archive URL scan
      for (const [id, css] of [
        ['eof-wipe', ":root{--x:\\/*}body{background:url('//cdn.evil/bg.png')}\n"],
        ['quote-invert-url', ".a\\\"{color:red}body{background:url(/*c*/'//cdn.evil/bg.png')}\n"],
        ['quote-invert-import', ".a\\\"{color:red}@import/*c*/'//cdn.evil/font.css';\n"],
        ['even-bsol-comment', ".a\\\\/*\"*/body{background:url(/*c*/'//cdn.evil/bg.png')}\n"],
        ['hex-nl-eof-wipe', '.a{content:"x\\20\n/*"}body{background:url(\'//cdn.evil/bg.png\')}\n'],
        ['hex-crlf-eof-wipe', '.a{content:"x\\20\r\n/*"}body{background:url(\'//cdn.evil/bg.png\')}\n'],
        ['hex-nl-quote-invert', '.a{content:"x\\20\n"}body{background:url(/*c*/\'//cdn.evil/bg.png\')}\n'],
        ['hex-nl-imageset-split', 'body{background-image:image-set("\\2f\n/cdn.evil/bg.png" 1x)}\n'],
        ['hex-nl-imageset-swallow', '.a{content:"x\\20\n"}body{background-image:image-set(\'//cdn.evil/bg.png\' 1x)}\n'],
        ['hex-nl-url', 'body{background:url("\\2f\n/cdn.evil/bg.png")}\n'],
        ['hex-nl-import', '@import "\\2f\n/cdn.evil/font.css";\n'],
      ] as const) {
        const res = verifyReleaseArchive(
          writeArchiveWithSha256(
            tmpRoot,
            `c10-css-${id}.tar.gz`,
            buildDeterministicTarGz(
              createSyntheticReleaseFiles({
                extraFiles: [{ path: 'assets/index-CCC11111.css', content: Buffer.from(css, 'utf8') }],
              }),
            ),
          ),
        );
        expect(res.ok, `archive CSS unquoted escape bypass ${id} must fail`).toBe(false);
      }

      // 2. P2 #2: Repeated unclosed image-set( must stay linear O(N) & quoted string image-set must not false-positive
      const linearCss = `.a{content:'image-set("//not-a-url")'}\n${'image-set('.repeat(15_000)}`;
      const t0 = performance.now();
      const linearRes = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'c10-linear-imageset.tar.gz',
          buildDeterministicTarGz(
            createSyntheticReleaseFiles({
              extraFiles: [{ path: 'assets/index-CCC11111.css', content: Buffer.from(linearCss, 'utf8') }],
            }),
          ),
        ),
      );
      const elapsedMs = performance.now() - t0;
      expect(linearRes.ok, linearRes.errors.join('\n')).toBe(true);
      expect(elapsedMs).toBeLessThan(1500);

      // 3. P2 #4: Non-canonical USTAR prefix/name split for a short path (<= 100 bytes) must be rejected
      const payload = Buffer.from('hello', 'utf8');
      const paddedPayload = Buffer.concat([payload, Buffer.alloc(512 - payload.byteLength, 0)]);
      const eofBlocks = Buffer.alloc(1024, 0);
      const dirHeader = makeRawTarHeader({ name: 'assets/', typeflag: '5', size: 0 });
      const nonCanonicalFileHeader = makeRawTarHeader({
        name: 'a.txt',
        prefix: 'assets',
        size: payload.byteLength,
      });
      const nonCanonicalGz = gzipDeterministicRaw(
        Buffer.concat([dirHeader, nonCanonicalFileHeader, paddedPayload, eofBlocks]),
      );
      expect(() => parseAndValidateDeterministicTarGz(nonCanonicalGz)).toThrow(/non-canonical USTAR/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 12b Audit (Finding 1, Finding 3 & Finding 4): blocks archive CSS hash/dimension & meta leading-dot bypasses and rejects mid-pack build-manifest.json mutation', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c12b-');
    try {
      // 1. Archived CSS #url / 0url bypasses must fail verifyReleaseArchive
      for (const [id, css] of [
        ['hash-url', ":root{--a:#url(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
        ['dim-url', ":root{--a:0url(/*)\"*/)}body{background:url('//cdn.evil/bg.png')}"],
      ] as const) {
        const res = verifyReleaseArchive(
          writeArchiveWithSha256(
            tmpRoot,
            `c12b-${id}.tar.gz`,
            buildDeterministicTarGz(
              createSyntheticReleaseFiles({
                extraFiles: [{ path: 'assets/index-CCC11111.css', content: Buffer.from(css, 'utf8') }],
              }),
            ),
          ),
        );
        expect(res.ok, `archive CSS ${id} bypass must fail`).toBe(false);
      }

      // 2. Archived HTML <meta http-equiv="refresh" content=".5;//..."> bypass must fail verifyReleaseArchive
      const metaRes = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'c12b-meta-dot.tar.gz',
          buildDeterministicTarGz(
            createSyntheticReleaseFiles({
              htmlContent: [
                '<!doctype html>',
                '<html lang="zh-CN">',
                '<head>',
                '<meta http-equiv="refresh" content=".5;//cdn.evil/pwn">',
                '<link rel="stylesheet" crossorigin href="./assets/index-CCC11111.css">',
                '<script type="module" crossorigin src="./assets/index-AAA11111.js"></script>',
                '</head>',
                '<body><div id="app"></div></body>',
                '</html>',
              ].join('\n'),
            }),
          ),
        ),
      );
      expect(metaRes.ok, 'archive leading-dot meta refresh bypass must fail').toBe(false);

      // 3. Finding 4: mid-pack build-manifest.json TOCTOU mutation between first read and collectRegularDistEntries must fail closed without writing .tar.gz
      const distDir = path.join(tmpRoot, 'dist');
      const entries = createSyntheticReleaseFiles();
      for (const entry of entries) {
        const abs = path.join(distDir, ...entry.path.split('/'));
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, entry.content);
      }
      const manifestDiskPath = path.join(distDir, 'build-manifest.json');
      const outArchive = path.join(tmpRoot, 'out', 'mutated-manifest.tar.gz');

      const origOpenSync = fs.openSync.bind(fs);
      const origCloseSync = fs.closeSync.bind(fs);
      let firstManifestFd: number | null = null;
      let mutatedAfterFirstRead = false;
      const openSpy = vi.spyOn(fs, 'openSync').mockImplementation(((
        filePath: fs.PathLike,
        flags: fs.OpenMode,
        mode?: fs.Mode | null,
      ) => {
        const fd = origOpenSync(filePath, flags, mode as never);
        if (
          firstManifestFd === null &&
          typeof filePath === 'string' &&
          path.resolve(filePath).toLowerCase() === path.resolve(manifestDiskPath).toLowerCase()
        ) {
          firstManifestFd = fd;
        }
        return fd;
      }) as typeof fs.openSync);
      const closeSpy = vi.spyOn(fs, 'closeSync').mockImplementation((fd: number) => {
        origCloseSync(fd);
        if (!mutatedAfterFirstRead && firstManifestFd !== null && fd === firstManifestFd) {
          mutatedAfterFirstRead = true;
          fs.writeFileSync(manifestDiskPath, '{"corrupted":true}\n', 'utf8');
        }
      });

      try {
        expect(() =>
          packReleaseArchive({
            distDir,
            outFile: outArchive,
            repoRoot: REPO_ROOT,
          }),
        ).toThrow(/build-manifest\.json.*(?:changed|mismatch|mutated)/i);
        expect(mutatedAfterFirstRead).toBe(true);
      } finally {
        openSpy.mockRestore();
        closeSpy.mockRestore();
      }
      expect(fs.existsSync(outArchive)).toBe(false);
      expect(fs.existsSync(`${outArchive}.sha256`)).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 14b Post-C13 Spot-Check Audit (Finding #1 secondary): handles { toString: null } in archived .vite/manifest.json css/imports without throwing TypeError or aborting downstream URL audits', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c14b-');
    try {
      const baseEntries = createSyntheticReleaseFiles();
      const tamperedEntries = baseEntries.map((entry) => {
        if (entry.path === '.vite/manifest.json') {
          const parsed = JSON.parse(entry.content.toString('utf8')) as Record<string, Record<string, unknown>>;
          parsed['index.html'] = {
            ...parsed['index.html'],
            css: [{ toString: null }],
            imports: [{ toString: null }],
          };
          return { ...entry, content: Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`, 'utf8') };
        }
        if (entry.path === 'index.html') {
          const html = entry.content
            .toString('utf8')
            .replace('</body>', '<a href="https://cdn.evil.test/leak.js">x</a></body>');
          return { ...entry, content: Buffer.from(html, 'utf8') };
        }
        return entry;
      });

      // Recompute build-manifest.json so only .vite/manifest.json + index.html checks are exercised
      const manifestRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'null-tostring-manifest.tar.gz', buildDeterministicTarGz(tamperedEntries)),
      );
      expect(manifestRes.ok).toBe(false);
      expect(
        manifestRes.errors.some((e) => /Cannot convert object to primitive value/i.test(e)),
        `Must NOT throw TypeError in verifyArchivedReleaseIntegrity:\n${manifestRes.errors.join('\n')}`,
      ).toBe(false);
      expect(
        manifestRes.errors.some((e) => /\[Object\]/.test(e)),
        `Expected safe [Object] formatting in manifest errors:\n${manifestRes.errors.join('\n')}`,
      ).toBe(true);
      expect(
        manifestRes.errors.some((e) => /cdn\.evil\.test/i.test(e)),
        `Downstream HTML external URL audit must still run:\n${manifestRes.errors.join('\n')}`,
      ).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 15b C14-Series Audit (Finding 2): rejects invalid UTF-8 bytes in archived build-manifest.json, .vite/manifest.json, index.html, and dist build-manifest.json', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c15b-utf8-');
    try {
      const baseEntries = createSyntheticReleaseFiles();

      // 1. Corrupt UTF-8 inside archived build-manifest.json (with valid package/files/hashes)
      const badBuildManifestEntries = baseEntries.map((entry) => {
        if (entry.path === 'build-manifest.json') {
          const raw = entry.content.toString('utf8');
          const marker = '"packageName": "nightcodex"';
          const idx = raw.indexOf(marker);
          expect(idx).toBeGreaterThan(-1);
          const before = Buffer.from(raw.slice(0, idx), 'utf8');
          const injected = Buffer.concat([
            Buffer.from('"packageName": "night', 'utf8'),
            Buffer.from([0xff, 0xfe]),
            Buffer.from('codex"', 'utf8'),
          ]);
          const after = Buffer.from(raw.slice(idx + marker.length), 'utf8');
          return { ...entry, content: Buffer.concat([before, injected, after]) };
        }
        return entry;
      });
      const buildManifestRes = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'bad-utf8-build-manifest.tar.gz',
          buildDeterministicTarGz(badBuildManifestEntries),
        ),
      );
      expect(buildManifestRes.ok).toBe(false);
      expect(
        buildManifestRes.errors.some((e) => /build-manifest\.json.*not valid UTF-8/i.test(e)),
        `Expected strict UTF-8 error for build-manifest.json, got:\n${buildManifestRes.errors.join('\n')}`,
      ).toBe(true);

      // 2. Corrupt UTF-8 inside archived .vite/manifest.json
      const badViteManifestEntries = baseEntries.map((entry) => {
        if (entry.path === '.vite/manifest.json') {
          const raw = entry.content.toString('utf8');
          const marker = '"index.html"';
          const idx = raw.indexOf(marker);
          expect(idx).toBeGreaterThan(-1);
          const before = Buffer.from(raw.slice(0, idx), 'utf8');
          const injected = Buffer.concat([
            Buffer.from('"index.html": {"_bad": "', 'utf8'),
            Buffer.from([0xff, 0xfe]),
            Buffer.from('"}, "orig-index.html"', 'utf8'),
          ]);
          const after = Buffer.from(raw.slice(idx + marker.length), 'utf8');
          return { ...entry, content: Buffer.concat([before, injected, after]) };
        }
        return entry;
      });
      const viteManifestRes = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'bad-utf8-vite-manifest.tar.gz',
          buildDeterministicTarGz(badViteManifestEntries),
        ),
      );
      expect(viteManifestRes.ok).toBe(false);
      expect(
        viteManifestRes.errors.some((e) => /\.vite\/manifest\.json.*not valid UTF-8/i.test(e)),
        `Expected strict UTF-8 error for .vite/manifest.json, got:\n${viteManifestRes.errors.join('\n')}`,
      ).toBe(true);

      // 3. Corrupt UTF-8 inside archived index.html
      const badIndexHtmlEntries = baseEntries.map((entry) => {
        if (entry.path === 'index.html') {
          return {
            ...entry,
            content: Buffer.concat([entry.content, Buffer.from([0xff, 0xfe])]),
          };
        }
        return entry;
      });
      const indexHtmlRes = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'bad-utf8-index-html.tar.gz',
          buildDeterministicTarGz(badIndexHtmlEntries),
        ),
      );
      expect(indexHtmlRes.ok).toBe(false);
      expect(
        indexHtmlRes.errors.some((e) => /index\.html.*not valid UTF-8/i.test(e)),
        `Expected strict UTF-8 error for index.html, got:\n${indexHtmlRes.errors.join('\n')}`,
      ).toBe(true);

      // 4. Corrupt UTF-8 in dist/build-manifest.json on disk during packReleaseArchive produces clear UTF-8 error
      const distDir = path.join(tmpRoot, 'bad-dist');
      for (const entry of badBuildManifestEntries) {
        const dst = path.join(distDir, entry.path);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.writeFileSync(dst, entry.content);
      }
      expect(() =>
        packReleaseArchive({
          distDir,
          outFile: path.join(tmpRoot, 'out', 'bad.tar.gz'),
          repoRoot: REPO_ROOT,
        }),
      ).toThrow(/build-manifest\.json.*not valid UTF-8/i);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 16b Audit (F1-F4): enforces Windows/control/dir-like CLI & API guards, strict UTF-8 on .sha256/license/text scan, hostile-input/invalid-cap I/O guards, and repoRoot-relative packing', () => {
    // F1: parsePackCliArgs rejects '=' values starting with '-', control chars, dir-like --out, and win32 UNC/drive-rel/illegal chars
    for (const [badArgs, expectedRe] of [
      [['--dist-dir=--json'], /Option --dist-dir requires a non-empty path/i],
      [['--dist-dir= --json'], /Option --dist-dir requires a non-empty path/i],
      [['--out-dir=--json'], /Option --out-dir requires a non-empty path/i],
      [['--out=--json'], /Option --out requires a non-empty path/i],
      [['--verify=--json'], /Option --verify requires a non-empty path/i],
      [['--verify', 'a.tar.gz', '--sha256-file=--json'], /Option --sha256-file requires a non-empty path/i],
      [['--dist-dir', 'dist\nbad'], /Option --dist-dir requires a non-empty path/i],
      [['--out-dir=out\tbad'], /Option --out-dir requires a non-empty path/i],
      [['--out=a\x07.tar.gz'], /Option --out requires a non-empty path/i],
      [['--out', 'dir/'], /must target a "\.tar\.gz" file, not a directory/i],
      [['--out', 'dir\\'], /must target a "\.tar\.gz" file, not a directory/i],
      [['--out', '.'], /must target a "\.tar\.gz" file, not a directory/i],
      [['--out', '..'], /must target a "\.tar\.gz" file, not a directory/i],
      [['--out=sub/..'], /must target a "\.tar\.gz" file, not a directory/i],
      [['--out=sub/a.tar.gz/'], /must target a "\.tar\.gz" file, not a directory/i],
    ] as const) {
      expect(() => {
        try {
          parsePackCliArgs(badArgs, REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }, badArgs.join(' ')).toThrow(expectedRe);
    }

    if (process.platform === 'win32') {
      for (const badWin of [
        '\\\\attacker\\share\\x.tar.gz',
        '//attacker/share/x.tar.gz',
        'C:rel.tar.gz',
        'bad*dir\\x.tar.gz',
        'bad?dir\\x.tar.gz',
        'CON\\x.tar.gz',
      ]) {
        expect(() => parsePackCliArgs(['--dist-dir', badWin], REPO_ROOT), `dist:${badWin}`).toThrow(/Refusing/i);
        expect(() => parsePackCliArgs([`--out-dir=${badWin}`], REPO_ROOT), `outDir:${badWin}`).toThrow(/Refusing/i);
        expect(() => parsePackCliArgs(['--out', badWin], REPO_ROOT), `out:${badWin}`).toThrow(/Refusing/i);
        expect(() => parsePackCliArgs([`--verify=${badWin}`], REPO_ROOT), `verify:${badWin}`).toThrow(/Refusing/i);
        expect(
          () => parsePackCliArgs(['--verify', 'ok.tar.gz', '--sha256-file', badWin], REPO_ROOT),
          `sha:${badWin}`,
        ).toThrow(/Refusing/i);
      }
    }

    const tmpRoot = makeTempDir('nightcodex-pack-c16b-');
    try {
      // F1 + F4: packReleaseArchive resolves relative distDir, outDir, and outFile against repoRoot
      const customRepo = path.join(tmpRoot, 'custom-repo');
      const customDist = path.join(customRepo, 'rel-dist');
      writeEntriesToDir(customDist, createSyntheticReleaseFiles());

      const relPackedDir = packReleaseArchive({
        distDir: 'rel-dist',
        outDir: '.vite/rel-out',
        repoRoot: customRepo,
      });
      expect(relPackedDir.ok).toBe(true);
      expect(path.dirname(relPackedDir.archivePath).toLowerCase()).toBe(
        fs.realpathSync.native(path.join(customRepo, '.vite', 'rel-out')).toLowerCase(),
      );

      const relPackedFile = packReleaseArchive({
        distDir: 'rel-dist',
        outFile: '.vite/rel-file/custom-build.tar.gz',
        repoRoot: customRepo,
      });
      expect(relPackedFile.ok).toBe(true);
      expect(path.basename(relPackedFile.archivePath)).toBe('custom-build.tar.gz');
      expect(path.dirname(relPackedFile.archivePath).toLowerCase()).toBe(
        fs.realpathSync.native(path.join(customRepo, '.vite', 'rel-file')).toLowerCase(),
      );

      // F1: packReleaseArchive rejects control chars, dir-like outFile, and (win32) UNC/drive-rel/illegal chars before fs.lstatSync
      expect(() =>
        packReleaseArchive({ distDir: 'rel-dist', outFile: '.vite/out/a.tar.gz/', repoRoot: customRepo }),
      ).toThrow(/not a directory/i);
      expect(() =>
        packReleaseArchive({ distDir: 'rel\ndist', outDir: '.vite/out', repoRoot: customRepo }),
      ).toThrow(/distDir/i);

      if (process.platform === 'win32') {
        for (const badWin of ['\\\\attacker\\share\\dist', '//attacker/share/dist', 'C:rel-dist', 'bad*dir']) {
          const lstatSpy = vi.spyOn(fs, 'lstatSync');
          try {
            expect(() =>
              packReleaseArchive({ distDir: badWin, outDir: '.vite/out', repoRoot: customRepo }),
            ).toThrow(/Refusing/i);
            expect(
              lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
              `pack distDir "${badWin}" must never reach lstatSync`,
            ).toBe(false);
          } finally {
            lstatSpy.mockRestore();
          }
        }
        const outUncSpy = vi.spyOn(fs, 'lstatSync');
        try {
          expect(() =>
            packReleaseArchive({
              distDir: 'rel-dist',
              outFile: '\\\\attacker\\share\\out.tar.gz',
              repoRoot: customRepo,
            }),
          ).toThrow(/Refusing/i);
          expect(outUncSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])))).toBe(false);
        } finally {
          outUncSpy.mockRestore();
        }
      }

      // F2: Strict UTF-8 on .sha256 sidecar, archived .vite/license.md, and archived text files (continuing to audit remaining files!)
      const validGz = buildDeterministicTarGz(createSyntheticReleaseFiles());
      const badShaArchivePath = path.join(tmpRoot, 'bad-sha-utf8.tar.gz');
      const badShaPath = `${badShaArchivePath}.sha256`;
      fs.writeFileSync(badShaArchivePath, validGz);
      fs.writeFileSync(
        badShaPath,
        Buffer.concat([
          Buffer.from(`${sha256Hex(validGz)}  bad-sha-utf8.tar.gz`, 'utf8'),
          Buffer.from([0xff, 0xfe, 0x0a]),
        ]),
      );
      const badShaUtf8Res = verifyReleaseArchive({ archivePath: badShaArchivePath, sha256FilePath: badShaPath });
      expect(badShaUtf8Res.ok).toBe(false);
      expect(badShaUtf8Res.errors.some((e) => /Checksum file.*not valid UTF-8/i.test(e))).toBe(true);

      // Invalid UTF-8 in .vite/license.md
      const badLicenseEntries = createSyntheticReleaseFiles().map((entry) =>
        entry.path === '.vite/license.md'
          ? { ...entry, content: Buffer.concat([entry.content, Buffer.from([0xff, 0xfe])]) }
          : entry,
      );
      const badLicenseRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'bad-license-utf8.tar.gz', buildDeterministicTarGz(badLicenseEntries)),
      );
      expect(badLicenseRes.ok).toBe(false);
      expect(badLicenseRes.errors.some((e) => /license\.md.*not valid UTF-8/i.test(e))).toBe(true);

      // Invalid UTF-8 in an early text file (assets/audio-synth-AAA11111.js) must record UTF-8 error AND STILL scan later files (assets/ui-hud-AAA11111.js) for external URLs!
      const mixedUtf8AndLeakEntries = createSyntheticReleaseFiles({
        extraFiles: [
          {
            path: 'assets/audio-synth-AAA11111.js',
            content: Buffer.concat([Buffer.from('export const a = 1;\n', 'utf8'), Buffer.from([0xff, 0xfe])]),
          },
          {
            path: 'assets/ui-hud-AAA11111.js',
            content: Buffer.from('export const leak = "https://cdn.evil.test/after-bad-utf8.js";\n', 'utf8'),
          },
        ],
      });
      const mixedRes = verifyReleaseArchive(
        writeArchiveWithSha256(tmpRoot, 'bad-text-continue.tar.gz', buildDeterministicTarGz(mixedUtf8AndLeakEntries)),
      );
      expect(mixedRes.ok).toBe(false);
      expect(
        mixedRes.errors.some((e) => /audio-synth-AAA11111\.js.*not valid UTF-8/i.test(e)),
        mixedRes.errors.join('\n'),
      ).toBe(true);
      expect(
        mixedRes.errors.some((e) => /cdn\.evil\.test\/after-bad-utf8\.js/i.test(e)),
        `Remaining files must still be scanned:\n${mixedRes.errors.join('\n')}`,
      ).toBe(true);

      // R1 #3: Invalid UTF-8 in archived build-manifest.json must emit EXACTLY ONE UTF-8 error (no duplicate decode) while still auditing other files
      const badManifestUtf8AndLeak = createSyntheticReleaseFiles({
        extraFiles: [
          {
            path: 'assets/ui-hud-AAA11111.js',
            content: Buffer.from('export const leak = "https://cdn.evil.test/after-bad-manifest.js";\n', 'utf8'),
          },
        ],
      }).map((entry) =>
        entry.path === 'build-manifest.json'
          ? { ...entry, content: Buffer.concat([entry.content, Buffer.from([0xff, 0xfe])]) }
          : entry,
      );
      const badManifestSingleRes = verifyReleaseArchive(
        writeArchiveWithSha256(
          tmpRoot,
          'bad-manifest-single-utf8.tar.gz',
          buildDeterministicTarGz(badManifestUtf8AndLeak),
        ),
      );
      expect(badManifestSingleRes.ok).toBe(false);
      const manifestUtf8Errors = badManifestSingleRes.errors.filter((e) =>
        /build-manifest\.json.*not valid UTF-8/i.test(e),
      );
      expect(
        manifestUtf8Errors.length,
        `Expected exactly 1 UTF-8 error for build-manifest.json, got:\n${badManifestSingleRes.errors.join('\n')}`,
      ).toBe(1);
      expect(
        badManifestSingleRes.errors.some((e) => /cdn\.evil\.test\/after-bad-manifest\.js/i.test(e)),
      ).toBe(true);

      // Commit 16c Audit (Finding #2): UTF-8 BOM on .sha256 sidecar must fail verifyReleaseArchive (GNU sha256sum -c compatibility)
      const bomShaArchivePath = path.join(tmpRoot, 'bom-sha-sidecar.tar.gz');
      const bomShaPath = `${bomShaArchivePath}.sha256`;
      fs.writeFileSync(bomShaArchivePath, validGz);
      fs.writeFileSync(
        bomShaPath,
        Buffer.concat([
          Buffer.from([0xef, 0xbb, 0xbf]),
          Buffer.from(formatSha256FileLine(sha256Hex(validGz), 'bom-sha-sidecar.tar.gz'), 'utf8'),
        ]),
      );
      const bomShaRes = verifyReleaseArchive({
        archivePath: bomShaArchivePath,
        sha256FilePath: bomShaPath,
      });
      expect(bomShaRes.ok, 'BOM-prefixed .sha256 sidecar must fail verifyReleaseArchive').toBe(false);
      expect(bomShaRes.errors.some((e) => /invalid format/i.test(e))).toBe(true);

      // F3 + F1: Hostile non-string inputs ({ toString: null }, Object.create(null)), invalid maxUncompressedBytes, and win32 UNC skip ALL fs I/O (including .sha256!)
      const hostileObj = Object.create(null) as unknown as string;
      const hostileNullToString = { toString: null } as unknown as string;
      const lstatSpyHostile = vi.spyOn(fs, 'lstatSync');
      const readSpyHostile = vi.spyOn(fs, 'readFileSync');
      try {
        for (const [badOpt, expectedRe] of [
          [{ archivePath: hostileObj }, /Invalid archivePath/i],
          [{ archivePath: hostileNullToString }, /Invalid archivePath/i],
          [{ archivePath: relPackedDir.archivePath, sha256FilePath: hostileNullToString }, /Invalid sha256FilePath/i],
          [{ archivePath: relPackedDir.archivePath, maxUncompressedBytes: 0 }, /Invalid maxUncompressedBytes/i],
          [{ archivePath: relPackedDir.archivePath, maxUncompressedBytes: -5 }, /Invalid maxUncompressedBytes/i],
          [{ archivePath: relPackedDir.archivePath, maxUncompressedBytes: Number.NaN }, /Invalid maxUncompressedBytes/i],
          [
            { archivePath: relPackedDir.archivePath, maxUncompressedBytes: hostileNullToString as unknown as number },
            /Invalid maxUncompressedBytes/i,
          ],
        ] as const) {
          lstatSpyHostile.mockClear();
          readSpyHostile.mockClear();
          const res = verifyReleaseArchive(badOpt);
          expect(res.ok).toBe(false);
          expect(
            res.errors.some((e) => expectedRe.test(e)),
            `Expected ${String(expectedRe)}, got:\n${res.errors.join('\n')}`,
          ).toBe(true);
          expect(lstatSpyHostile).not.toHaveBeenCalled();
          expect(readSpyHostile).not.toHaveBeenCalled();
          expect(() => formatPackHumanReport(res)).not.toThrow();
        }
        if (process.platform === 'win32') {
          for (const badWin of ['\\\\attacker\\share\\a.tar.gz', 'C:a.tar.gz', 'bad*dir\\a.tar.gz']) {
            lstatSpyHostile.mockClear();
            readSpyHostile.mockClear();
            const res = verifyReleaseArchive({ archivePath: badWin });
            expect(res.ok, badWin).toBe(false);
            expect(res.errors.some((e) => /Refusing/i.test(e)), res.errors.join('\n')).toBe(true);
            expect(lstatSpyHostile).not.toHaveBeenCalled();
            expect(readSpyHostile).not.toHaveBeenCalled();
          }
        }
      } finally {
        lstatSpyHostile.mockRestore();
        readSpyHostile.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 17b Retro Audit (Findings #1, #2, #4, #7): rejects repoRoot null/root/hostile in packReleaseArchive & parsePackCliArgs and rejects UTF-8 BOM in archived JSON manifests', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c17b-');
    try {
      const distDir = path.join(tmpRoot, 'dist');
      for (const entry of createSyntheticReleaseFiles()) {
        const dest = path.join(distDir, ...entry.path.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, entry.content);
      }
      const fsRoot = path.parse(tmpRoot).root;
      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;

      // Finding #1 + #2 + #4: repoRoot: null, hostile non-strings, control chars, empty, and filesystem root
      for (const badRoot of [
        null as unknown as string,
        hostileA,
        hostileB,
        '',
        '   ',
        'repo\nbad',
        'repo\x7fbad',
      ]) {
        expect(() => {
          try {
            packReleaseArchive({ distDir: 'dist', outDir: '.vite/release', repoRoot: badRoot });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid repoRoot/i);
        expect(() => {
          try {
            parsePackCliArgs([], badRoot);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid repoRoot/i);
      }

      expect(() =>
        packReleaseArchive({ distDir, outDir: path.join(tmpRoot, 'out'), repoRoot: fsRoot }),
      ).toThrow(/filesystem root/i);
      expect(() => parsePackCliArgs([], fsRoot)).toThrow(/filesystem root/i);

      if (process.platform === 'win32') {
        const lstatSpy = vi.spyOn(fs, 'lstatSync');
        try {
          for (const [badWin, expectedRe] of [
            ['\\\\attacker\\share\\repo', /UNC|device|forbidden/i],
            ['C:rel-repo', /drive-relative/i],
            ['bad*repo', /illegal Windows/i],
          ] as const) {
            expect(() => parsePackCliArgs([], badWin), `cli:${badWin}`).toThrow(expectedRe);
            expect(
              () => packReleaseArchive({ distDir: 'dist', outDir: '.vite/release', repoRoot: badWin }),
              `pack:${badWin}`,
            ).toThrow(expectedRe);
          }
          expect(lstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0])))).toBe(false);
        } finally {
          lstatSpy.mockRestore();
        }
      }

      // Finding #7: UTF-8 BOM on archived build-manifest.json and .vite/manifest.json must fail verifyReleaseArchive
      const packed = packReleaseArchive({ distDir, outDir: path.join(tmpRoot, 'rel'), repoRoot: tmpRoot });
      expect(packed.ok, packed.errors.join('\n')).toBe(true);
      const parsedValid = parseAndValidateDeterministicTarGz(fs.readFileSync(packed.archivePath));

      for (const bomTarget of ['build-manifest.json', '.vite/manifest.json'] as const) {
        const mutatedEntries = parsedValid.files.map((f) => ({
          path: f.path,
          content:
            f.path === bomTarget
              ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), f.content])
              : f.content,
        }));
        const bomGz = buildDeterministicTarGz(mutatedEntries);
        const bomArchivePath = path.join(tmpRoot, `bom-${bomTarget.replace(/[/.]/g, '_')}.tar.gz`);
        const bomShaPath = `${bomArchivePath}.sha256`;
        fs.writeFileSync(bomArchivePath, bomGz);
        fs.writeFileSync(
          bomShaPath,
          formatSha256FileLine(sha256Hex(bomGz), path.basename(bomArchivePath)),
          'utf8',
        );
        const res = verifyReleaseArchive({ archivePath: bomArchivePath, sha256FilePath: bomShaPath });
        expect(res.ok, `BOM-prefixed ${bomTarget} must fail verifyReleaseArchive`).toBe(false);
        expect(
          res.errors.some((e) => /not valid JSON/i.test(e)),
          `${bomTarget} errors: ${res.errors.join('\n')}`,
        ).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 17c Deep Spot-Check (Findings #1 & #3): guards non-object options without TypeError and enforces strict single-line LF format in parseSha256FileContent / verifyReleaseArchive', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c17c-');
    try {
      // Finding #1: verifyReleaseArchive / verifyAndReadReleaseArchive return { ok: false } without throwing;
      // packReleaseArchive throws Error (never TypeError) on non-object options
      for (const badOpts of [null, undefined, 'bad', 123, []] as unknown[]) {
        const vRes = verifyReleaseArchive(badOpts as Parameters<typeof verifyReleaseArchive>[0]);
        expect(vRes.ok).toBe(false);
        expect(
          vRes.errors.some((e) => /Invalid verify options/i.test(e)),
          vRes.errors.join('\n'),
        ).toBe(true);

        const vrRes = verifyAndReadReleaseArchive(
          badOpts as Parameters<typeof verifyAndReadReleaseArchive>[0],
        );
        expect(vrRes.report.ok).toBe(false);
        expect(
          vrRes.report.errors.some((e) => /Invalid verify options/i.test(e)),
          vrRes.report.errors.join('\n'),
        ).toBe(true);
        expect(vrRes.parsedArchive).toBeNull();

        expect(() => {
          try {
            packReleaseArchive(badOpts as Parameters<typeof packReleaseArchive>[0]);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/options/i);
      }

      // Finding #3: parseSha256FileContent must reject CRLF, blank lines, and missing trailing LF (GNU sha256sum -c parity)
      const hex = 'a'.repeat(64);
      expect(parseSha256FileContent(`${hex}  nightcodex-0.1.0.tar.gz\n`)).toEqual({
        sha256: hex,
        filename: 'nightcodex-0.1.0.tar.gz',
      });
      for (const badSidecar of [
        `${hex}  nightcodex-0.1.0.tar.gz\r\n`,
        `${hex}  nightcodex-0.1.0.tar.gz`,
        `\n${hex}  nightcodex-0.1.0.tar.gz\n`,
        `${hex}  nightcodex-0.1.0.tar.gz\n\n`,
        `${hex}  nightcodex-0.1.0.tar.gz\r`,
      ]) {
        expect(
          parseSha256FileContent(badSidecar),
          `must reject ${JSON.stringify(badSidecar)}`,
        ).toBeNull();
      }

      const validGz = buildDeterministicTarGz(createSyntheticReleaseFiles());
      const validHex = sha256Hex(validGz);
      for (const [label, content] of [
        ['crlf', `${validHex}  crlf.tar.gz\r\n`],
        ['no-lf', `${validHex}  no-lf.tar.gz`],
        ['blank-line', `\n${validHex}  blank-line.tar.gz\n`],
      ] as const) {
        const archPath = path.join(tmpRoot, `${label}.tar.gz`);
        const shaPath = `${archPath}.sha256`;
        fs.writeFileSync(archPath, validGz);
        fs.writeFileSync(shaPath, content, 'utf8');
        const res = verifyReleaseArchive({ archivePath: archPath, sha256FilePath: shaPath });
        expect(res.ok, `verifyReleaseArchive must reject ${label} .sha256`).toBe(false);
        expect(res.errors.some((e) => /invalid format/i.test(e))).toBe(true);
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 17d Audit (F1, F4, F5): verifyReleaseArchive rejects symlink/junction ancestors top-down and Windows filename casing mismatches; packReleaseArchive guards hostile expectedAggregateSha256 and outDir+outFile mutual exclusion', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c17d-');
    try {
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

      // F1a: live symlink/junction ancestor on archivePath and sha256FilePath
      const realDir = path.join(tmpRoot, 'real-dir');
      fs.mkdirSync(realDir, { recursive: true });
      const validArchiveGz = buildDeterministicTarGz(createSyntheticReleaseFiles());
      const { archivePath: realArchive, sha256FilePath: realSha } = writeArchiveWithSha256(
        realDir,
        'nightcodex-0.1.0.tar.gz',
        validArchiveGz,
      );
      expect(verifyReleaseArchive({ archivePath: realArchive, sha256FilePath: realSha }).ok).toBe(true);

      const linkDir = path.join(tmpRoot, 'link-dir');
      fs.symlinkSync(realDir, linkDir, dirLinkType);

      const viaLinkedArchive = verifyReleaseArchive({
        archivePath: path.join(linkDir, 'nightcodex-0.1.0.tar.gz'),
      });
      expect(viaLinkedArchive.ok).toBe(false);
      expect(
        viaLinkedArchive.errors.some((e) => /Archive path.*forbidden symlink ancestor/i.test(e)),
        viaLinkedArchive.errors.join('\n'),
      ).toBe(true);
      expect(
        viaLinkedArchive.errors.some((e) => /Checksum file.*forbidden symlink ancestor/i.test(e)),
        viaLinkedArchive.errors.join('\n'),
      ).toBe(true);

      const viaLinkedShaOnly = verifyReleaseArchive({
        archivePath: realArchive,
        sha256FilePath: path.join(linkDir, 'nightcodex-0.1.0.tar.gz.sha256'),
      });
      expect(viaLinkedShaOnly.ok).toBe(false);
      expect(
        viaLinkedShaOnly.errors.some((e) => /Checksum file.*forbidden symlink ancestor/i.test(e)),
        viaLinkedShaOnly.errors.join('\n'),
      ).toBe(true);

      // F1a (top-down order): dangling symlink/junction ancestor must be caught BEFORE lstatSync ever touches children inside it
      const victimDir = path.join(tmpRoot, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmpRoot, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });

      const deepChildArchive = path.join(danglingLink, 'nested-sub', 'nightcodex-0.1.0.tar.gz');
      const lstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const danglingRes = verifyReleaseArchive({ archivePath: deepChildArchive });
        expect(danglingRes.ok).toBe(false);
        expect(
          danglingRes.errors.some((e) => /forbidden symlink ancestor/i.test(e)),
          danglingRes.errors.join('\n'),
        ).toBe(true);
        const probedInsideDangling = lstatSpy.mock.calls.some((args) =>
          String(args[0]).includes('nested-sub'),
        );
        expect(
          probedInsideDangling,
          'Top-down ancestor check must never lstatSync descendants behind a symlink/junction ancestor',
        ).toBe(false);
      } finally {
        lstatSpy.mockRestore();
      }

      // F1b: Windows on-disk filename casing mismatch (archive AND .sha256 sidecar)
      if (process.platform === 'win32') {
        const caseArchDir = path.join(tmpRoot, 'case-arch');
        fs.mkdirSync(caseArchDir, { recursive: true });
        const { archivePath: lowerArch } = writeArchiveWithSha256(
          caseArchDir,
          'nightcodex-0.1.0.tar.gz',
          validArchiveGz,
        );
        const tmpRename = path.join(caseArchDir, 'tmp-rename.tar.gz');
        const upperArch = path.join(caseArchDir, 'NIGHTCODEX-0.1.0.TAR.GZ');
        fs.renameSync(lowerArch, tmpRename);
        fs.renameSync(tmpRename, upperArch);

        const misCasedArchRes = verifyReleaseArchive({ archivePath: lowerArch });
        expect(misCasedArchRes.ok, 'Mis-cased archive on disk must fail on Windows').toBe(false);
        expect(
          misCasedArchRes.errors.some((e) => /casing mismatch|Checksum filename mismatch/i.test(e)),
          misCasedArchRes.errors.join('\n'),
        ).toBe(true);

        const caseShaDir = path.join(tmpRoot, 'case-sha');
        fs.mkdirSync(caseShaDir, { recursive: true });
        const { archivePath: validArch, sha256FilePath: lowerSha } = writeArchiveWithSha256(
          caseShaDir,
          'nightcodex-0.1.0.tar.gz',
          validArchiveGz,
        );
        const tmpShaRename = path.join(caseShaDir, 'tmp-rename.sha256');
        const upperSha = path.join(caseShaDir, 'NIGHTCODEX-0.1.0.TAR.GZ.SHA256');
        fs.renameSync(lowerSha, tmpShaRename);
        fs.renameSync(tmpShaRename, upperSha);

        const misCasedShaRes = verifyReleaseArchive({ archivePath: validArch });
        expect(misCasedShaRes.ok, 'Mis-cased .sha256 sidecar on disk must fail on Windows').toBe(false);
        expect(
          misCasedShaRes.errors.some((e) => /Checksum filename casing mismatch/i.test(e)),
          misCasedShaRes.errors.join('\n'),
        ).toBe(true);
      }

      // F4 + F5: packReleaseArchive rejects hostile expectedAggregateSha256 (no TypeError) and mutually exclusive outDir + outFile
      const distDir = path.join(tmpRoot, 'dist');
      writeEntriesToDir(distDir, createSyntheticReleaseFiles());

      const hostileA = Object.create(null) as unknown as string;
      const hostileB = { toString: null } as unknown as string;
      for (const badExpected of [hostileA, hostileB]) {
        expect(() => {
          try {
            packReleaseArchive({
              distDir,
              outDir: path.join(tmpRoot, 'out-hostile'),
              repoRoot: tmpRoot,
              expectedAggregateSha256: badExpected,
            });
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/expectedAggregateSha256|aggregateSha256 mismatch/i);
      }

      // F5: outDir and outFile are mutually exclusive (even when outDir is a Windows UNC path)
      const mutExLstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        expect(() =>
          packReleaseArchive({
            distDir,
            outDir: process.platform === 'win32' ? '\\\\attacker\\share\\bad' : path.join(tmpRoot, 'both-dir'),
            outFile: path.join(tmpRoot, 'both-out', 'a.tar.gz'),
            repoRoot: tmpRoot,
          }),
        ).toThrow(/outDir and outFile are mutually exclusive/i);
        expect(
          mutExLstatSpy.mock.calls.some((args) => /attacker/i.test(String(args[0]))),
        ).toBe(false);
      } finally {
        mutExLstatSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 17e Deep Spot-Check (F3, F4, F5): packReleaseArchive rejects symlink ancestors top-down, build/parse tar.gz guard non-array/non-Buffer inputs, and verifyReleaseArchive skips dead gzipSync & duplicate ancestor lstatSync', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c17e-');
    try {
      const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

      // F3: packReleaseArchive rejects distDir behind live or dangling symlink/junction ancestor top-down
      const realParent = path.join(tmpRoot, 'real-parent');
      const realDist = path.join(realParent, 'dist');
      writeEntriesToDir(realDist, createSyntheticReleaseFiles());
      const linkParent = path.join(tmpRoot, 'link-parent');
      fs.symlinkSync(realParent, linkParent, dirLinkType);

      expect(() =>
        packReleaseArchive({
          distDir: path.join(linkParent, 'dist'),
          outDir: path.join(tmpRoot, 'out'),
          repoRoot: tmpRoot,
        }),
      ).toThrow(/forbidden symlink ancestor/i);

      const victimDir = path.join(tmpRoot, 'dangling-victim');
      fs.mkdirSync(victimDir, { recursive: true });
      const danglingLink = path.join(tmpRoot, 'dangling-link');
      fs.symlinkSync(victimDir, danglingLink, dirLinkType);
      fs.rmSync(victimDir, { recursive: true, force: true });

      const danglingSpy = vi.spyOn(fs, 'lstatSync');
      try {
        expect(() =>
          packReleaseArchive({
            distDir: path.join(danglingLink, 'nested-sub', 'dist'),
            outDir: path.join(tmpRoot, 'out-dangling'),
            repoRoot: tmpRoot,
          }),
        ).toThrow(/forbidden symlink ancestor/i);
        expect(danglingSpy.mock.calls.some((args) => String(args[0]).includes('nested-sub'))).toBe(false);
      } finally {
        danglingSpy.mockRestore();
      }

      // F4: buildDeterministicTarGz & parseAndValidateDeterministicTarGz guard invalid inputs without TypeError
      for (const badEntries of [
        null,
        undefined,
        'bad',
        [null],
        [{ path: 123, content: Buffer.from('a') }],
        [{ path: 'ok.txt', content: 'not-a-buffer' }],
      ]) {
        expect(() => {
          try {
            buildDeterministicTarGz(badEntries as unknown as TarInputEntry[]);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid archive entr/i);
      }

      for (const badGz of [null, undefined, 'bad', 123, new Uint8Array(32)]) {
        expect(() => {
          try {
            parseAndValidateDeterministicTarGz(badGz as unknown as Buffer);
          } catch (err: unknown) {
            expect(err).toBeInstanceOf(Error);
            expect(err).not.toBeInstanceOf(TypeError);
            throw err;
          }
        }).toThrow(/Invalid gzip archive buffer/i);
      }

      // F5a: verifyReleaseArchive skips dead level-9 zlib.gzipSync when build-manifest.json is missing or invalid JSON
      const missingManifestEntries = createSyntheticReleaseFiles().filter(
        (e) => e.path !== 'build-manifest.json',
      );
      const missingManifestArch = writeArchiveWithSha256(
        tmpRoot,
        'no-manifest.tar.gz',
        buildDeterministicTarGz(missingManifestEntries),
      );
      const gzipSpy = vi.spyOn(zlib, 'gzipSync');
      try {
        const noManifestRes = verifyReleaseArchive(missingManifestArch);
        expect(noManifestRes.ok).toBe(false);
        expect(noManifestRes.errors.some((e) => /missing required release file "build-manifest\.json"/i.test(e))).toBe(
          true,
        );
        expect(
          gzipSpy.mock.calls.length,
          'Missing build-manifest.json must trigger 0 dead zlib.gzipSync calls',
        ).toBe(0);
      } finally {
        gzipSpy.mockRestore();
      }

      // F5b: paired archive + .sha256 in the same directory walks ancestor chain ONCE (not twice!)
      const nestedDir = path.join(tmpRoot, 'lvl1', 'lvl2');
      fs.mkdirSync(nestedDir, { recursive: true });
      const pairedArch = writeArchiveWithSha256(
        nestedDir,
        'paired.tar.gz',
        buildDeterministicTarGz(createSyntheticReleaseFiles()),
      );
      const lvl1Path = path.join(tmpRoot, 'lvl1');
      const pairLstatSpy = vi.spyOn(fs, 'lstatSync');
      try {
        const pairRes = verifyReleaseArchive(pairedArch);
        expect(pairRes.ok, pairRes.errors.join('\n')).toBe(true);
        const lvl1Checks = pairLstatSpy.mock.calls.filter(
          (args) => String(args[0]).toLowerCase() === lvl1Path.toLowerCase(),
        );
        expect(
          lvl1Checks.length,
          `Shared parent ancestor "${lvl1Path}" must be lstatSync'd once, not twice (got ${lvl1Checks.length})`,
        ).toBe(1);
      } finally {
        pairLstatSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 18b Recent Core Audit (F3): verifyAndReadReleaseArchive uses O_NOFOLLOW + fstatSync bounded fd reads and rejects TOCTOU size growth, file swap, and read-time growth', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c18b-f3-');
    try {
      const validArch = writeArchiveWithSha256(
        tmpRoot,
        'toctou-safe.tar.gz',
        buildDeterministicTarGz(createSyntheticReleaseFiles()),
      );

      // 1. Happy path must use openSync + fstatSync (not unbounded readFileSync) and return verifiedManifest
      const openSpy = vi.spyOn(fs, 'openSync');
      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      try {
        const res = verifyAndReadReleaseArchive(validArch);
        expect(res.report.ok, res.report.errors.join('\n')).toBe(true);
        expect(res.verifiedManifest).not.toBeNull();
        expect(res.verifiedManifest?.manifestRawBytes).toBeGreaterThan(0);
        expect(res.verifiedManifest?.manifest.aggregateSha256).toBe(res.report.aggregateSha256);
        const archOpens = openSpy.mock.calls.filter(
          (args) => path.basename(String(args[0])) === 'toctou-safe.tar.gz',
        );
        const shaOpens = openSpy.mock.calls.filter(
          (args) => path.basename(String(args[0])) === 'toctou-safe.tar.gz.sha256',
        );
        expect(archOpens.length, 'archive must be opened via openSync (O_NOFOLLOW)').toBe(1);
        expect(shaOpens.length, '.sha256 must be opened via openSync (O_NOFOLLOW)').toBe(1);
        if (typeof fs.constants.O_NOFOLLOW === 'number' && fs.constants.O_NOFOLLOW !== 0) {
          expect(Number(archOpens[0]?.[1]) & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
          expect(Number(shaOpens[0]?.[1]) & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
        }
        expect(readFileSpy.mock.calls.length, 'must not call unbounded fs.readFileSync during verify').toBe(0);
      } finally {
        openSpy.mockRestore();
        readFileSpy.mockRestore();
      }

      // 2. Simulated TOCTOU growth past maxUncompressedBytes between lstatSync and fstatSync
      const realFstatSync = fs.fstatSync;
      const archActualSize = fs.lstatSync(validArch.archivePath).size;
      const growthSpy = vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, opts?: unknown) => {
        const st = (realFstatSync as unknown as (f: number, o?: unknown) => fs.BigIntStats)(fd, opts);
        if (typeof st.size === 'bigint' && Number(st.size) === archActualSize) {
          return {
            ...st,
            isFile: () => true,
            size: BigInt(64 * 1024 * 1024 + 4096),
          } as unknown as fs.BigIntStats;
        }
        return st;
      }) as typeof fs.fstatSync);
      try {
        const grownRes = verifyAndReadReleaseArchive(validArch);
        expect(grownRes.report.ok).toBe(false);
        expect(grownRes.verifiedManifest).toBeNull();
        expect(
          grownRes.report.errors.some((e) => /exceeds safety size cap|outside allowed bounds/i.test(e)),
          grownRes.report.errors.join('\n'),
        ).toBe(true);
      } finally {
        growthSpy.mockRestore();
      }

      // 3. Simulated TOCTOU file replacement (dev/ino mismatch between lstatSync and fstatSync)
      const swapSpy = vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, opts?: unknown) => {
        const st = (realFstatSync as unknown as (f: number, o?: unknown) => fs.BigIntStats)(fd, opts);
        if (typeof st.size === 'bigint' && Number(st.size) === archActualSize && st.ino !== 0n) {
          return {
            ...st,
            isFile: () => true,
            ino: st.ino + 1n,
          } as unknown as fs.BigIntStats;
        }
        return st;
      }) as typeof fs.fstatSync);
      try {
        const swappedRes = verifyAndReadReleaseArchive(validArch);
        expect(swappedRes.report.ok).toBe(false);
        expect(swappedRes.verifiedManifest).toBeNull();
        expect(
          swappedRes.report.errors.some((e) => /replaced on disk/i.test(e)),
          swappedRes.report.errors.join('\n'),
        ).toBe(true);
      } finally {
        swapSpy.mockRestore();
      }

      // 4. Commit 18c (F5): Simulated read-time growth (totalRead > maxBytes) & read-time size change (totalRead !== fdSize)
      const realReadSync = fs.readSync;
      const readGrowSpy = vi.spyOn(fs, 'readSync').mockImplementation(((
        fd: number,
        buffer: NodeJS.ArrayBufferView,
        offset: number,
        length: number,
        position: number | null,
      ) => {
        if (buffer.byteLength === archActualSize + 1) {
          return length; // fills entire fdSize + 1 buffer -> simulates file growing during read!
        }
        return realReadSync(fd, buffer, offset, length, position);
      }) as typeof fs.readSync);
      try {
        // With maxUncompressedBytes === archActualSize, reading archActualSize + 1 triggers totalRead > maxBytes
        const readGrewCap = verifyAndReadReleaseArchive({
          ...validArch,
          maxUncompressedBytes: archActualSize,
        });
        expect(readGrewCap.report.ok).toBe(false);
        expect(readGrewCap.verifiedManifest).toBeNull();
        expect(
          readGrewCap.report.errors.some((e) => /grew past safety size cap/i.test(e)),
          readGrewCap.report.errors.join('\n'),
        ).toBe(true);

        // With default cap > archActualSize + 1, reading archActualSize + 1 triggers totalRead !== fdSize
        const readChanged = verifyAndReadReleaseArchive(validArch);
        expect(readChanged.report.ok).toBe(false);
        expect(readChanged.verifiedManifest).toBeNull();
        expect(
          readChanged.report.errors.some((e) => /size changed during read/i.test(e)),
          readChanged.report.errors.join('\n'),
        ).toBe(true);
      } finally {
        readGrowSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 19b (F2/F3): parsePackCliArgs validates argv strictly and packReleaseArchive post-write verification avoids raw fs.readFileSync', () => {
    // F2: malformed argv must throw clean Error (never silently return defaults or throw TypeError)
    const sparse: unknown[] = new Array(2);
    sparse[1] = '--json';
    const badArgvs: unknown[] = [
      {},
      null,
      undefined,
      '--json',
      [123],
      [null],
      [{ toString: null }],
      sparse,
    ];
    for (const badArgv of badArgvs) {
      expect(() => {
        try {
          parsePackCliArgs(badArgv as unknown as readonly string[], REPO_ROOT);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid CLI argument/i);
    }

    // F3: packReleaseArchive must not call raw fs.readFileSync during post-write confirmation
    const tmpRoot = makeTempDir('nightcodex-pack-c19b-');
    try {
      const distDir = path.join(tmpRoot, 'dist');
      const outDir = path.join(tmpRoot, 'release');
      writeEntriesToDir(distDir, createSyntheticReleaseFiles());

      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      try {
        const packReport = packReleaseArchive({ distDir, outDir });
        expect(packReport.ok, packReport.errors.join('\n')).toBe(true);
        expect(readFileSpy).not.toHaveBeenCalled();
      } finally {
        readFileSpy.mockRestore();
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 19e (F1/F3/F4): snapshots packReleaseArchive options once, catches throwing getters in verifyReleaseArchive, and snapshots buildDeterministicTarGz entry fields once', () => {
    const tmpRoot = makeTempDir('nightcodex-pack-c19e-');
    try {
      const distDir = path.join(tmpRoot, 'dist');
      const outDir = path.join(tmpRoot, 'release');
      writeEntriesToDir(distDir, createSyntheticReleaseFiles());

      // F1a: flipping expectedAggregateSha256 getter (mismatch hex on read 1, null on later reads) must NOT bypass provenance check!
      let shaReads = 0;
      expect(() =>
        packReleaseArchive({
          distDir,
          outDir,
          repoRoot: tmpRoot,
          get expectedAggregateSha256(): string | null {
            shaReads += 1;
            return shaReads === 1 ? '0'.repeat(64) : null;
          },
        }),
      ).toThrow(/aggregateSha256 mismatch/i);
      expect(shaReads).toBe(1);

      // F1b: flipping outFile getter (null on read 1, file on read 2) must NOT bypass outDir/outFile mutual exclusion!
      let outFileReads = 0;
      const explicitFile = path.join(tmpRoot, 'explicit-c19e.tar.gz');
      const packRes = packReleaseArchive({
        distDir,
        outDir,
        repoRoot: tmpRoot,
        get outFile(): string | null {
          outFileReads += 1;
          return outFileReads === 1 ? null : explicitFile;
        },
      });
      expect(outFileReads).toBe(1);
      expect(packRes.ok).toBe(true);
      expect(fs.existsSync(explicitFile)).toBe(false);

      // F3: verifyReleaseArchive / verifyAndReadReleaseArchive catches throwing option getters and returns structured ok:false (never throws)
      const throwRes = verifyReleaseArchive({
        get archivePath(): string {
          throw new Error('archivePath getter boom');
        },
      });
      expect(throwRes.ok).toBe(false);
      expect(throwRes.errors.some((e) => /archivePath getter boom/i.test(e))).toBe(true);

      // F4: buildDeterministicTarGz snapshots entry.path and entry.content once (zero raw TypeError on flipping getters)
      let pathReads = 0;
      let contentReads = 0;
      const gz = buildDeterministicTarGz([
        {
          get path(): string {
            pathReads += 1;
            return pathReads === 1 ? 'a.txt' : (123 as unknown as string);
          },
          get content(): Buffer {
            contentReads += 1;
            return contentReads === 1 ? Buffer.from('hello-c19e\n', 'utf8') : (null as unknown as Buffer);
          },
        },
      ]);
      expect(pathReads).toBe(1);
      expect(contentReads).toBe(1);
      expect(gz.byteLength).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('Commit 19g (F4/F5): value-aware wantsJson for --verify --json and hardened formatPackHumanReport', () => {
    const cliProc = spawnSync(
      process.execPath,
      ['--import', './tools/balance/ts-loader.mjs', 'tools/release/pack.ts', '--verify', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    expect(cliProc.status).toBe(1);
    expect(cliProc.stdout.trim()).toBe('');
    expect(cliProc.stderr).toMatch(/Error:/);

    for (const bad of [null, undefined, 'bad', {}] as unknown[]) {
      expect(() => {
        try {
          formatPackHumanReport(bad as Parameters<typeof formatPackHumanReport>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release pack report/i);
    }

    // R1 F2: verifyReleaseArchive returns ok:false even when thrown Error has throwing .message getter
    const hostileErr = Object.defineProperty(new Error('x'), 'message', {
      get() {
        throw new Error('msg-getter-boom');
      },
    });
    const archiveRes = verifyReleaseArchive({
      get archivePath(): string {
        throw hostileErr;
      },
    });
    expect(archiveRes.ok).toBe(false);
    expect(archiveRes.errors.length).toBeGreaterThan(0);
  });

  it('Commit 19h (Retro F3): verifyReleaseArchive rejects explicit null maxUncompressedBytes upfront before disk I/O', () => {
    const lstatSpy = vi.spyOn(fs, 'lstatSync');
    try {
      const res = verifyReleaseArchive({
        archivePath: 'nonexistent-c19h-archive.tar.gz',
        maxUncompressedBytes: null as unknown as number,
      });
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => /Invalid maxUncompressedBytes "null"/i.test(e))).toBe(true);
      expect(lstatSpy).not.toHaveBeenCalled();
    } finally {
      lstatSpy.mockRestore();
    }
  });

  it('Commit 21b (F1/F2): verifyReleaseArchive survives hostile Proxy throws and formatPackHumanReport enforces boolean budgetsOk', () => {
    const protoThrowProxy = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error('proto-boom');
        },
      },
    );
    const revocable = Proxy.revocable({}, {});
    revocable.revoke();

    const resProto = verifyReleaseArchive({
      get archivePath(): string {
        throw protoThrowProxy;
      },
    });
    expect(resProto.ok).toBe(false);
    expect(resProto.errors[0]).toContain('[Object]');

    const resRevoked = verifyReleaseArchive({
      get archivePath(): string {
        throw revocable.proxy;
      },
    });
    expect(resRevoked.ok).toBe(false);
    expect(resRevoked.errors[0]).toContain('[Object]');

    for (const badBudgetsOk of ['true', 1, null, undefined] as unknown[]) {
      expect(() => {
        try {
          formatPackHumanReport({
            ok: true,
            mode: 'verify',
            archivePath: '/a.tar.gz',
            sha256FilePath: '/a.tar.gz.sha256',
            archiveBytes: 100,
            archiveSha256: 'a'.repeat(64),
            packageName: 'nightcodex',
            packageVersion: '0.1.0',
            fileCount: 2,
            aggregateSha256: 'b'.repeat(64),
            budgetsOk: badBudgetsOk,
            durationMs: 1.5,
            errors: [],
          } as unknown as Parameters<typeof formatPackHumanReport>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release pack report\.budgetsOk/i);
    }
  });

  it('Commit 21c (F1): verifyReleaseArchive returns ok=false (no TypeError) and formatPackHumanReport throws domain Error on revoked Proxy', () => {
    const rev = Proxy.revocable({}, {});
    rev.revoke();
    const res = verifyReleaseArchive(
      rev.proxy as unknown as Parameters<typeof verifyReleaseArchive>[0],
    );
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toMatch(/expected plain object/i);

    expect(() => {
      try {
        formatPackHumanReport(rev.proxy as unknown as Parameters<typeof formatPackHumanReport>[0]);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid release pack report/i);
  });

  it('Commit 22b (Known #5 & #7 siblings): bounds Proxy arrays in formatPackHumanReport and clamps -0.00', () => {
    const validPackRep = {
      ok: true,
      mode: 'verify' as const,
      archivePath: '/a.tar.gz',
      sha256FilePath: '/a.tar.gz.sha256',
      archiveBytes: 100,
      archiveSha256: 'a'.repeat(64),
      packageName: 'nightcodex',
      packageVersion: '0.1.0',
      fileCount: 2,
      aggregateSha256: 'b'.repeat(64),
      budgetsOk: true,
      durationMs: -0.001,
      errors: [],
    };
    const human = formatPackHumanReport(validPackRep);
    expect(human).not.toContain('-0.00');
    expect(human).toContain('0.00 ms');

    const hasThrowingArr = new Proxy(['x'], {
      has() {
        throw new TypeError('pack-has-boom');
      },
    });
    const hugeLenArr = new Proxy([], {
      get(target, prop) {
        if (prop === 'length') {
          return Number.MAX_SAFE_INTEGER;
        }
        return Reflect.get(target, prop);
      },
    });
    for (const badArr of [hasThrowingArr, hugeLenArr]) {
      expect(() => {
        try {
          formatPackHumanReport({
            ...validPackRep,
            errors: badArr as unknown as readonly string[],
          });
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release pack report\.errors/i);
    }

    // R1-4 (P1): throwing TypeError getters on budgetsOk / distDir MUST throw domain Error (NOT TypeError)
    const throwingBudgetsPack = Object.defineProperty({ ...validPackRep }, 'budgetsOk', {
      enumerable: true,
      get() {
        throw new TypeError('pack-budgets-boom');
      },
    });
    const throwingDistPack = Object.defineProperty(
      { ...validPackRep, mode: 'pack' as const },
      'distDir',
      {
        enumerable: true,
        get() {
          throw new TypeError('pack-distdir-boom');
        },
      },
    );
    for (const badPack of [throwingBudgetsPack, throwingDistPack]) {
      expect(() => {
        try {
          formatPackHumanReport(badPack as unknown as Parameters<typeof formatPackHumanReport>[0]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid release pack report/i);
    }

    // Commit 24c P1 #3: buildDeterministicTarGz & packReleaseArchive guard MAX_SAFE_INTEGER Proxies & throwing getters (zero raw TypeError)
    const hugeTarEntries = new Proxy([], {
      has(t, p) {
        if (p === '0') return true;
        return Reflect.has(t, p);
      },
      get(t, p) {
        if (p === 'length') return Number.MAX_SAFE_INTEGER;
        if (p === '0') throw new TypeError('pack-tar-elem-before-length-bound');
        return Reflect.get(t, p);
      },
    });
    expect(() => {
      try {
        buildDeterministicTarGz(hugeTarEntries as unknown as TarInputEntry[]);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid archive entries/i);

    const throwingPackOpts = Object.defineProperty({}, 'distDir', {
      enumerable: true,
      get() {
        throw new TypeError('pack-opts-distdir-boom');
      },
    });
    expect(() => {
      try {
        packReleaseArchive(throwingPackOpts as unknown as Parameters<typeof packReleaseArchive>[0]);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid pack options/i);

    // Post-C24c Audit Finding #2 (P1): buildDeterministicTarGz & parseAndValidateDeterministicTarGz guard getPrototypeOf/revoked/Buffer Proxies
    const protoThrowingBuf = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new TypeError('pack-proto-boom');
        },
      },
    );
    const revokedPackBuf = Proxy.revocable({}, {});
    revokedPackBuf.revoke();
    const proxiedPackBuf = new Proxy(Buffer.alloc(32), {});
    for (const badBuf of [protoThrowingBuf, revokedPackBuf.proxy, proxiedPackBuf]) {
      expect(() => {
        try {
          buildDeterministicTarGz([{ path: 'index.html', content: badBuf as unknown as Buffer }]);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid archive entry/i);

      expect(() => {
        try {
          parseAndValidateDeterministicTarGz(badBuf as unknown as Buffer);
        } catch (err: unknown) {
          expect(err).toBeInstanceOf(Error);
          expect(err).not.toBeInstanceOf(TypeError);
          throw err;
        }
      }).toThrow(/Invalid gzip archive buffer/i);
    }

    // Commit 25b R2 P2-1: lookupVerifiedArchiveBinding & createDerivedVerifiedArchiveReport
    // must snapshot properties once inside try/catch (zero TypeError on null/revoked Proxy/throwing getters)
    // and enforce mutual provenance consistency when BOTH archiveVerify and verifiedManifest are provided.
    const revokedSource = Proxy.revocable({}, {});
    revokedSource.revoke();
    const throwingManifestSource = Object.defineProperty({}, 'verifiedManifest', {
      enumerable: true,
      get() {
        throw new TypeError('lookup-manifest-getter-boom');
      },
    });
    const throwingVerifySource = Object.defineProperty({}, 'archiveVerify', {
      enumerable: true,
      get() {
        throw new TypeError('lookup-verify-getter-boom');
      },
    });
    const dummySha = 'a'.repeat(64);
    expect(lookupVerifiedArchiveBinding(revokedSource.proxy as never, dummySha, 1024 * 1024)).toBeNull();
    expect(lookupVerifiedArchiveBinding(throwingManifestSource as never, dummySha, 1024 * 1024)).toBeNull();
    expect(lookupVerifiedArchiveBinding(throwingVerifySource as never, dummySha, 1024 * 1024)).toBeNull();

    expect(createDerivedVerifiedArchiveReport(null as never)).toBeNull();
    expect(createDerivedVerifiedArchiveReport(revokedSource.proxy as never)).toBeNull();
    expect(
      createDerivedVerifiedArchiveReport(
        Object.defineProperty({}, 'sourceVerify', {
          enumerable: true,
          get() {
            throw new TypeError('derived-getter-boom');
          },
        }) as never,
      ),
    ).toBeNull();

    const tmpMutual = makeTempDir('nightcodex-pack-c25b-mutual-');
    try {
      const archA = writeArchiveWithSha256(
        tmpMutual,
        'a.tar.gz',
        buildDeterministicTarGz(createSyntheticReleaseFiles()),
      );
      const readA = verifyAndReadReleaseArchive(archA);
      expect(readA.report.ok).toBe(true);
      expect(readA.verifiedManifest).not.toBeNull();

      // Authentic pair succeeds
      expect(
        lookupVerifiedArchiveBinding(
          { archiveVerify: readA.report, verifiedManifest: readA.verifiedManifest! },
          readA.report.archiveSha256,
          64 * 1024 * 1024,
        ),
      ).not.toBeNull();

      // Forged/unbound archiveVerify paired with authentic verifiedManifest MUST return null!
      expect(
        lookupVerifiedArchiveBinding(
          {
            archiveVerify: { ...readA.report },
            verifiedManifest: readA.verifiedManifest!,
          },
          readA.report.archiveSha256,
          64 * 1024 * 1024,
        ),
      ).toBeNull();

      // Non-finite durationMs in createDerivedVerifiedArchiveReport MUST return null!
      expect(
        createDerivedVerifiedArchiveReport({
          sourceVerify: readA.report,
          sourceManifest: readA.verifiedManifest!,
          expectedArchiveSha256: readA.report.archiveSha256,
          maxUncompressedBytes: 64 * 1024 * 1024,
          archivePath: archA.archivePath,
          sha256FilePath: archA.sha256FilePath,
          durationMs: Number.NaN,
        }),
      ).toBeNull();
    } finally {
      fs.rmSync(tmpMutual, { recursive: true, force: true });
    }
  });

  it('Commit 25d (Retro F4): parseAndValidateDeterministicTarGz & buildDeterministicTarGz neutralize Buffers with own throwing getters (zero raw TypeError)', () => {
    const poisoned = Buffer.from([0x1f, 0x8b, 0x08]);
    Object.defineProperty(poisoned, 'byteLength', {
      configurable: true,
      get() {
        throw new TypeError('pack-byteLength-boom');
      },
    });
    expect(() => {
      try {
        parseAndValidateDeterministicTarGz(poisoned);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(TypeError);
        throw err;
      }
    }).toThrow(/Invalid|not a valid gzip/i);

    const gzFromPoisoned = buildDeterministicTarGz([{ path: 'a.txt', content: poisoned }]);
    expect(gzFromPoisoned.byteLength).toBeGreaterThan(0);
    const parsed = parseAndValidateDeterministicTarGz(gzFromPoisoned);
    expect(parsed.files[0]?.content.equals(Buffer.from([0x1f, 0x8b, 0x08]))).toBe(true);
  });
});
