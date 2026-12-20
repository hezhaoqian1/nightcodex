import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game: { canvas: null } = { canvas: null };

      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { parseBootQuery } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  MAX_SEED_SYNC_URL_LENGTH,
  buildSeedSyncedUrl,
  syncBrowserSeedQueryParam,
  type BrowserSeedSyncWindowLike,
  type SyncBrowserSeedQueryParamOptions,
} from '../src/scenes/exploreSceneHelpers';

interface InstalledBrowserWindow {
  readonly location: {
    href: string;
    pathname: string;
    search: string;
    hash: string;
  };
  readonly history: {
    state: unknown;
    replaceState: ReturnType<typeof vi.fn>;
    pushState: ReturnType<typeof vi.fn>;
  };
  readonly restore: () => void;
}

function parseUrlParts(rawUrl: string): {
  href: string;
  pathname: string;
  search: string;
  hash: string;
} {
  const parsed = new URL(rawUrl, 'http://127.0.0.1:16780');
  return {
    href: parsed.href,
    pathname: parsed.pathname,
    search: parsed.search,
    hash: parsed.hash,
  };
}

function installFakeBrowserWindow(
  initialUrl: string,
  options?: {
    readonly initialHistoryState?: unknown;
    readonly replaceStateImpl?: (data: unknown, unused: string, url?: string | URL | null) => void;
  },
): InstalledBrowserWindow {
  const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const loc = parseUrlParts(initialUrl);

  const pushState = vi.fn();
  const replaceState = vi.fn(
    function (
      this: unknown,
      data: unknown,
      unused: string,
      nextUrl?: string | URL | null,
    ): void {
      if (this !== fakeHistory) {
        throw new TypeError("Failed to execute 'replaceState' on 'History': Illegal invocation");
      }
      if (options?.replaceStateImpl !== undefined) {
        options.replaceStateImpl(data, unused, nextUrl);
        return;
      }
      fakeHistory.state = data;
      if (typeof nextUrl === 'string' && nextUrl.length > 0) {
        const nextParts = parseUrlParts(nextUrl);
        loc.href = nextParts.href;
        loc.pathname = nextParts.pathname;
        loc.search = nextParts.search;
        loc.hash = nextParts.hash;
      }
    },
  );

  const fakeHistory: {
    state: unknown;
    replaceState: ReturnType<typeof vi.fn>;
    pushState: ReturnType<typeof vi.fn>;
  } = {
    state: options && 'initialHistoryState' in options ? options.initialHistoryState : null,
    replaceState,
    pushState,
  };

  const fakeWindow = {
    location: loc,
    history: fakeHistory,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });

  return {
    location: loc,
    history: fakeHistory,
    restore(): void {
      if (prevWindowDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'window');
      } else {
        Object.defineProperty(globalThis, 'window', prevWindowDesc);
      }
    },
  };
}

interface ExploreSceneTestAccess {
  runState: { readonly seed: number; readonly phase: string } | null;
  readonly isPreview: boolean;
  handleKeyDown(event: {
    code: string;
    key: string;
    repeat: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    defaultPrevented?: boolean;
    target?: unknown;
    preventDefault: () => void;
  }): void;
  handleRestartRequest(seedOverride?: number): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  dispatch(input: { readonly type: 'restart'; readonly seed?: number }): void;
}

const activeCleanups: Array<() => void> = [];

afterEach(() => {
  let firstError: unknown = undefined;
  while (activeCleanups.length > 0) {
    const cleanup = activeCleanups.pop();
    try {
      cleanup?.();
    } catch (err) {
      if (firstError === undefined) {
        firstError = err;
      }
    }
  }
  if (firstError !== undefined) {
    throw firstError;
  }
});

describe('R149 Track C: buildSeedSyncedUrl pure URL helper', () => {
  it('updates ?seed= while preserving origin, pathname, other query params, param order, and #hash', () => {
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?seed=20270187', 20270188)).toBe(
      'http://127.0.0.1:16780/?seed=20270188',
    );
    expect(
      buildSeedSyncedUrl('http://127.0.0.1:16780/?foo=1&seed=123&bar=2#floor-2', 124),
    ).toBe('http://127.0.0.1:16780/?foo=1&seed=124&bar=2#floor-2');
    expect(
      buildSeedSyncedUrl('/nightcodex/?fresh=1&seed=20270187&floors=3&floortheme=1#top', 20270188),
    ).toBe('/nightcodex/?fresh=1&seed=20270188&floors=3&floortheme=1#top');
  });

  it('collapses duplicate ?seed= parameters cleanly in place', () => {
    expect(
      buildSeedSyncedUrl('http://127.0.0.1:16780/?foo=1&seed=20270187&bar=2&seed=999#h', 20270188),
    ).toBe('http://127.0.0.1:16780/?foo=1&seed=20270188&bar=2#h');
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?seed=20270188&seed=999', 20270188)).toBe(
      'http://127.0.0.1:16780/?seed=20270188',
    );
  });

  it('returns null when ?seed= is absent so clean URLs are never polluted', () => {
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/', 20270188)).toBeNull();
    expect(buildSeedSyncedUrl('/', 20270188)).toBeNull();
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?debug=1#top', 20270188)).toBeNull();
    expect(
      buildSeedSyncedUrl('http://127.0.0.1:16780/?seedless=20270187&myseed=1', 20270188),
    ).toBeNull();
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/#?seed=20270187', 20270188)).toBeNull();
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?SEED=20270187', 20270188)).toBeNull();
  });

  it('returns null when existing ?seed= already matches nextSeed (avoids redundant replaceState)', () => {
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?seed=20270188', 20270188)).toBeNull();
    expect(
      buildSeedSyncedUrl('http://127.0.0.1:16780/?foo=1&seed=20270188&bar=2#hash', 20270188),
    ).toBeNull();
  });

  it('accepts valid non-negative safe integer seeds (including 0 and uint32 max) and rejects invalid seeds/URLs', () => {
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?seed=1', 0)).toBe(
      'http://127.0.0.1:16780/?seed=0',
    );
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?seed=1', -0)).toBe(
      'http://127.0.0.1:16780/?seed=0',
    );
    expect(buildSeedSyncedUrl('http://127.0.0.1:16780/?seed=1', 0xffffffff)).toBe(
      'http://127.0.0.1:16780/?seed=4294967295',
    );

    const invalidSeeds: unknown[] = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      123.45,
      -1,
      -20270187,
      Number.MAX_SAFE_INTEGER + 1,
      '20270188',
      null,
      undefined,
    ];
    for (const bad of invalidSeeds) {
      expect(
        buildSeedSyncedUrl('http://127.0.0.1:16780/?seed=20270187', bad as number),
      ).toBeNull();
    }

    expect(buildSeedSyncedUrl('', 20270188)).toBeNull();
    expect(buildSeedSyncedUrl(null as unknown as string, 20270188)).toBeNull();
  });

  it('[P1-1] refuses to rewrite empty or invalid ?seed= URLs where parseBootQuery returns explicitSeed: null, while accepting valid parseBootQuery seeds', () => {
    const invalidExistingSeedUrls = [
      'http://127.0.0.1:16780/?seed=',
      'http://127.0.0.1:16780/?seed',
      'http://127.0.0.1:16780/?seed=abc',
      'http://127.0.0.1:16780/?seed=1.5',
      'http://127.0.0.1:16780/?seed=%2B123',
      'http://127.0.0.1:16780/?seed=999999999999999999999',
      'http://127.0.0.1:16780/?seed=abc&seed=20270187',
      'http://127.0.0.1:16780/?foo=1&seed=&bar=2#hash',
    ];
    for (const url of invalidExistingSeedUrls) {
      expect(parseBootQuery(new URL(url).search).explicitSeed).toBeNull();
      expect(buildSeedSyncedUrl(url, 20270188), `must not rewrite ${url}`).toBeNull();
    }

    // Valid parseBootQuery seeds (0, negative safe int, padded whitespace, valid first seed with trailing duplicate)
    const validExistingSeedCases: ReadonlyArray<readonly [string, string]> = [
      ['http://127.0.0.1:16780/?seed=0', 'http://127.0.0.1:16780/?seed=20270188'],
      ['http://127.0.0.1:16780/?seed=-5', 'http://127.0.0.1:16780/?seed=20270188'],
      ['http://127.0.0.1:16780/?seed=%2020270187%20', 'http://127.0.0.1:16780/?seed=20270188'],
      ['http://127.0.0.1:16780/?seed=20270187&seed=999', 'http://127.0.0.1:16780/?seed=20270188'],
      ['http://127.0.0.1:16780/?seed=20270187&seed=abc', 'http://127.0.0.1:16780/?seed=20270188'],
    ];
    for (const [inputUrl, expectedUrl] of validExistingSeedCases) {
      expect(parseBootQuery(new URL(inputUrl).search).explicitSeed).not.toBeNull();
      expect(buildSeedSyncedUrl(inputUrl, 20270188)).toBe(expectedUrl);
    }
  });

  it('[P2-2] rejects oversized URLs above MAX_SEED_SYNC_URL_LENGTH in O(1) without stalling', () => {
    expect(MAX_SEED_SYNC_URL_LENGTH).toBe(65_536);

    const basePrefix = 'http://127.0.0.1:16780/?seed=20270187&pad=';
    const exactLimitUrl = basePrefix + 'a'.repeat(MAX_SEED_SYNC_URL_LENGTH - basePrefix.length);
    expect(exactLimitUrl.length).toBe(MAX_SEED_SYNC_URL_LENGTH);
    expect(buildSeedSyncedUrl(exactLimitUrl, 20270188)).toBe(
      'http://127.0.0.1:16780/?seed=20270188&pad=' +
        'a'.repeat(MAX_SEED_SYNC_URL_LENGTH - basePrefix.length),
    );

    const overByOneUrl = exactLimitUrl + 'a';
    expect(overByOneUrl.length).toBe(MAX_SEED_SYNC_URL_LENGTH + 1);
    expect(buildSeedSyncedUrl(overByOneUrl, 20270188)).toBeNull();

    const tenMbUrl = basePrefix + 'a'.repeat(10_000_000);
    const startMs = performance.now();
    expect(buildSeedSyncedUrl(tenMbUrl, 20270188)).toBeNull();
    expect(performance.now() - startMs).toBeLessThan(50);
  });
});

describe('R149 Track C: syncBrowserSeedQueryParam browser guard & fail-safety', () => {
  it('calls history.replaceState with preserved history.state and never calls pushState', () => {
    const preservedState = { page: 'nightcodex', depth: 2 };
    const pushState = vi.fn();
    let observedThis: unknown = null;
    const replaceState = vi.fn(function (this: unknown) {
      observedThis = this;
    });
    const historyObj = {
      state: preservedState,
      replaceState,
      pushState,
    };
    const win: BrowserSeedSyncWindowLike = {
      location: {
        href: 'http://127.0.0.1:16780/?foo=1&seed=20270187&bar=2#keep',
      },
      history: historyObj,
    };

    const synced = syncBrowserSeedQueryParam(20270188, { win });
    expect(synced).toBe(true);
    expect(observedThis).toBe(historyObj);
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(replaceState).toHaveBeenCalledWith(
      preservedState,
      '',
      'http://127.0.0.1:16780/?foo=1&seed=20270188&bar=2#keep',
    );
    expect(pushState).not.toHaveBeenCalled();
  });

  it('normalizes undefined history.state to null while preserving falsy non-nullish states and pathname+search+hash fallback', () => {
    const replaceStateUndef = vi.fn();
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: { pathname: '/play', search: '?seed=20270187&mode=1', hash: '#sec' },
          history: { state: undefined, replaceState: replaceStateUndef },
        },
      }),
    ).toBe(true);
    expect(replaceStateUndef).toHaveBeenCalledWith(null, '', '/play?seed=20270188&mode=1#sec');

    const replaceStateZero = vi.fn();
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: { href: 'http://127.0.0.1:16780/?seed=20270187' },
          history: { state: 0, replaceState: replaceStateZero },
        },
      }),
    ).toBe(true);
    expect(replaceStateZero).toHaveBeenCalledWith(0, '', 'http://127.0.0.1:16780/?seed=20270188');
  });

  it('skips when ?seed= is absent, already equal, isPreview is true, or nextSeed is invalid', () => {
    const replaceState = vi.fn();
    const makeWin = (href: string): BrowserSeedSyncWindowLike => ({
      location: { href },
      history: { state: null, replaceState },
    });

    expect(syncBrowserSeedQueryParam(20270188, { win: makeWin('http://127.0.0.1:16780/') })).toBe(
      false,
    );
    expect(
      syncBrowserSeedQueryParam(20270188, { win: makeWin('http://127.0.0.1:16780/?debug=1#top') }),
    ).toBe(false);
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: makeWin('http://127.0.0.1:16780/?seed=20270188'),
      }),
    ).toBe(false);
    expect(
      syncBrowserSeedQueryParam(20270188, {
        isPreview: true,
        win: makeWin('http://127.0.0.1:16780/?seed=20270187'),
      }),
    ).toBe(false);
    expect(
      syncBrowserSeedQueryParam(Number.NaN, {
        win: makeWin('http://127.0.0.1:16780/?seed=20270187'),
      }),
    ).toBe(false);
    expect(
      syncBrowserSeedQueryParam(Number.POSITIVE_INFINITY, {
        win: makeWin('http://127.0.0.1:16780/?seed=20270187'),
      }),
    ).toBe(false);
    expect(
      syncBrowserSeedQueryParam(20270188.5, {
        win: makeWin('http://127.0.0.1:16780/?seed=20270187'),
      }),
    ).toBe(false);
    expect(
      syncBrowserSeedQueryParam(-5, {
        win: makeWin('http://127.0.0.1:16780/?seed=20270187'),
      }),
    ).toBe(false);

    expect(replaceState).not.toHaveBeenCalled();
  });

  it('is completely fail-safe in headless / missing / throwing / SecurityError / single-read TOCTOU environments', () => {
    // 1. Headless (no global window) and null window
    expect(() => syncBrowserSeedQueryParam(20270188)).not.toThrow();
    expect(syncBrowserSeedQueryParam(20270188)).toBe(false);
    expect(syncBrowserSeedQueryParam(20270188, { win: null })).toBe(false);
    expect(syncBrowserSeedQueryParam(20270188, { win: {} })).toBe(false);
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: { location: { href: 'http://127.0.0.1:16780/?seed=20270187' }, history: null },
      }),
    ).toBe(false);
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: { href: 'http://127.0.0.1:16780/?seed=20270187' },
          history: { state: null, replaceState: undefined },
        },
      }),
    ).toBe(false);

    // 2. Throwing getters on location, href, history, history.state, and SecurityError in replaceState
    const secErr = (): never => {
      throw new DOMException('Blocked by sandboxed iframe', 'SecurityError');
    };

    const throwingLocationWin = {} as BrowserSeedSyncWindowLike;
    Object.defineProperty(throwingLocationWin, 'location', { get: secErr });
    expect(syncBrowserSeedQueryParam(20270188, { win: throwingLocationWin })).toBe(false);

    const throwingHrefLoc = {} as { href?: string };
    Object.defineProperty(throwingHrefLoc, 'href', { get: secErr });
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: { location: throwingHrefLoc, history: { state: null, replaceState: vi.fn() } },
      }),
    ).toBe(false);

    const throwingHistoryWin = {
      location: { href: 'http://127.0.0.1:16780/?seed=20270187' },
    } as BrowserSeedSyncWindowLike;
    Object.defineProperty(throwingHistoryWin, 'history', { get: secErr });
    expect(syncBrowserSeedQueryParam(20270188, { win: throwingHistoryWin })).toBe(false);

    const replaceStateAfterThrowingState = vi.fn<
      (data: unknown, unused: string, url?: string | URL | null) => void
    >();
    const throwingStateHistory: {
      state?: unknown;
      replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
    } = {
      replaceState: replaceStateAfterThrowingState,
    };
    Object.defineProperty(throwingStateHistory, 'state', { get: secErr });
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: { href: 'http://127.0.0.1:16780/?seed=20270187' },
          history: throwingStateHistory,
        },
      }),
    ).toBe(false);
    expect(replaceStateAfterThrowingState).not.toHaveBeenCalled();

    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: { href: 'http://127.0.0.1:16780/?seed=20270187' },
          history: {
            state: null,
            replaceState: () => {
              secErr();
            },
          },
        },
      }),
    ).toBe(false);

    // 3. Single-read TOCTOU guarantee: each getter is read at most once
    let locReads = 0;
    let hrefReads = 0;
    let histReads = 0;
    let stateReads = 0;
    let replaceFnReads = 0;
    const singleReadReplace = vi.fn();
    const singleReadHistory = {};
    Object.defineProperty(singleReadHistory, 'state', {
      get() {
        stateReads += 1;
        if (stateReads > 1) throw new Error('history.state read more than once');
        return { ok: true };
      },
    });
    Object.defineProperty(singleReadHistory, 'replaceState', {
      get() {
        replaceFnReads += 1;
        if (replaceFnReads > 1) throw new Error('history.replaceState read more than once');
        return singleReadReplace;
      },
    });
    const singleReadLoc = {};
    Object.defineProperty(singleReadLoc, 'href', {
      get() {
        hrefReads += 1;
        if (hrefReads > 1) throw new Error('location.href read more than once');
        return 'http://127.0.0.1:16780/?seed=20270187';
      },
    });
    const singleReadWin = {};
    Object.defineProperty(singleReadWin, 'location', {
      get() {
        locReads += 1;
        if (locReads > 1) throw new Error('window.location read more than once');
        return singleReadLoc;
      },
    });
    Object.defineProperty(singleReadWin, 'history', {
      get() {
        histReads += 1;
        if (histReads > 1) throw new Error('window.history read more than once');
        return singleReadHistory;
      },
    });

    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: singleReadWin as unknown as BrowserSeedSyncWindowLike,
      }),
    ).toBe(true);
    expect(locReads).toBe(1);
    expect(hrefReads).toBe(1);
    expect(histReads).toBe(1);
    expect(stateReads).toBe(1);
    expect(replaceFnReads).toBe(1);
    expect(singleReadReplace).toHaveBeenCalledTimes(1);
  });

  it('[P2-1] single-reads globalThis.window on production path and safely ignores null/primitive options', () => {
    const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    activeCleanups.push(() => {
      if (prevWindowDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'window');
      } else {
        Object.defineProperty(globalThis, 'window', prevWindowDesc);
      }
    });

    let windowReads = 0;
    const replaceState = vi.fn();
    const fakeWin: BrowserSeedSyncWindowLike = {
      location: { href: 'http://127.0.0.1:16780/?seed=20270187' },
      history: { state: { k: 1 }, replaceState },
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      get() {
        windowReads += 1;
        if (windowReads > 1) {
          throw new Error('globalThis.window read more than once');
        }
        return fakeWin;
      },
    });

    expect(syncBrowserSeedQueryParam(20270188, { isPreview: false })).toBe(true);
    expect(windowReads).toBe(1);
    expect(replaceState).toHaveBeenCalledTimes(1);

    // Null and primitive options must NOT throw TypeError (`'win' in options`) and still sync via globalThis.window
    for (const oddOptions of [null, 'bad', 42, true] as unknown[]) {
      windowReads = 0;
      expect(() =>
        syncBrowserSeedQueryParam(20270188, oddOptions as SyncBrowserSeedQueryParamOptions),
      ).not.toThrow();
      windowReads = 0;
      expect(
        syncBrowserSeedQueryParam(20270188, oddOptions as SyncBrowserSeedQueryParamOptions),
      ).toBe(true);
      expect(windowReads).toBe(1);
    }
  });

  it('[P2-2] rejects oversized 10MB href and pathname+search+hash fallback URLs in O(1) before concatenating', () => {
    const replaceState = vi.fn();
    const bigPad = 'x'.repeat(10_000_000);

    const startHrefMs = performance.now();
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: { href: `http://127.0.0.1:16780/?seed=20270187&pad=${bigPad}` },
          history: { state: null, replaceState },
        },
      }),
    ).toBe(false);
    expect(performance.now() - startHrefMs).toBeLessThan(50);

    const startFallbackSearchMs = performance.now();
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: { pathname: '/', search: `?seed=20270187&pad=${bigPad}`, hash: '' },
          history: { state: null, replaceState },
        },
      }),
    ).toBe(false);
    expect(performance.now() - startFallbackSearchMs).toBeLessThan(50);

    const startFallbackPartsMs = performance.now();
    expect(
      syncBrowserSeedQueryParam(20270188, {
        win: {
          location: {
            pathname: `/${'p'.repeat(40_000)}`,
            search: '?seed=20270187',
            hash: `#${'h'.repeat(40_000)}`,
          },
          history: { state: null, replaceState },
        },
      }),
    ).toBe(false);
    expect(performance.now() - startFallbackPartsMs).toBeLessThan(50);

    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe('R149 Track C: ExploreScene end-to-end [R] quick-restart & new-seed URL sync', () => {
  it('syncs ?seed= on [R] quick-restart across consecutive restarts while preserving params, #hash, and history.state', () => {
    const initialHistoryState = { session: 'r149' };
    const env = installFakeBrowserWindow(
      'http://127.0.0.1:16780/?foo=1&seed=20270187&bar=2#floor-1',
      { initialHistoryState },
    );
    activeCleanups.push(env.restore);

    const scene = new ExploreScene();
    activeCleanups.push(() => scene.dispose());
    const access = scene as unknown as ExploreSceneTestAccess;

    expect(access.isPreview).toBe(false);
    expect(access.runState?.seed).toBe(20270187);
    expect(env.history.replaceState).not.toHaveBeenCalled();

    // First [R] quick-restart: 20270187 -> 20270188
    const prevent1 = vi.fn();
    access.handleKeyDown({
      code: 'KeyR',
      key: 'r',
      repeat: false,
      preventDefault: prevent1,
    });

    expect(prevent1).toHaveBeenCalledTimes(1);
    expect(access.runState?.seed).toBe(20270188);
    expect(env.history.replaceState).toHaveBeenCalledTimes(1);
    expect(env.history.replaceState).toHaveBeenLastCalledWith(
      initialHistoryState,
      '',
      'http://127.0.0.1:16780/?foo=1&seed=20270188&bar=2#floor-1',
    );
    expect(env.location.href).toBe('http://127.0.0.1:16780/?foo=1&seed=20270188&bar=2#floor-1');
    expect(parseBootQuery(env.location.search).explicitSeed).toBe(20270188);
    expect(env.history.pushState).not.toHaveBeenCalled();

    // Second [R] quick-restart: 20270188 -> 20270189
    access.handleKeyDown({
      code: 'KeyR',
      key: 'r',
      repeat: false,
      preventDefault: vi.fn(),
    });
    expect(access.runState?.seed).toBe(20270189);
    expect(env.history.replaceState).toHaveBeenCalledTimes(2);
    expect(env.location.href).toBe('http://127.0.0.1:16780/?foo=1&seed=20270189&bar=2#floor-1');
    expect(parseBootQuery(env.location.search).explicitSeed).toBe(20270189);

    // Restarting with identical seedOverride (20270189) must NOT trigger a redundant replaceState
    access.launchHubRun({ seedOverride: 20270189 });
    expect(access.runState?.seed).toBe(20270189);
    expect(env.history.replaceState).toHaveBeenCalledTimes(2);

    // Direct dispatch({ type: 'restart', seed: 20270999 }) also syncs URL cleanly
    access.dispatch({ type: 'restart', seed: 20270999 });
    expect(access.runState?.seed).toBe(20270999);
    expect(env.history.replaceState).toHaveBeenCalledTimes(3);
    expect(env.location.href).toBe('http://127.0.0.1:16780/?foo=1&seed=20270999&bar=2#floor-1');
  });

  it('never modifies clean URLs that do not already contain ?seed= on [R] restart', () => {
    const env = installFakeBrowserWindow('http://127.0.0.1:16780/?floors=3#top');
    activeCleanups.push(env.restore);

    const scene = new ExploreScene();
    activeCleanups.push(() => scene.dispose());
    const access = scene as unknown as ExploreSceneTestAccess;
    const bootSeed = access.runState?.seed ?? 0;

    access.handleKeyDown({
      code: 'KeyR',
      key: 'r',
      repeat: false,
      preventDefault: vi.fn(),
    });

    expect(access.runState?.seed).not.toBe(bootSeed);
    expect(env.history.replaceState).not.toHaveBeenCalled();
    expect(env.history.pushState).not.toHaveBeenCalled();
    expect(env.location.href).toBe('http://127.0.0.1:16780/?floors=3#top');
  });

  it('[P1-1] ExploreScene [R] restart never rewrites invalid/empty ?seed= URLs into isolated seed mode', () => {
    for (const invalidUrl of [
      'http://127.0.0.1:16780/?seed=',
      'http://127.0.0.1:16780/?seed=abc',
      'http://127.0.0.1:16780/?seed=abc&seed=20270187',
    ]) {
      const env = installFakeBrowserWindow(invalidUrl);
      activeCleanups.push(env.restore);

      const scene = new ExploreScene();
      activeCleanups.push(() => scene.dispose());
      const access = scene as unknown as ExploreSceneTestAccess;

      expect(parseBootQuery(env.location.search).explicitSeed).toBeNull();
      access.handleKeyDown({
        code: 'KeyR',
        key: 'r',
        repeat: false,
        preventDefault: vi.fn(),
      });

      expect(env.history.replaceState).not.toHaveBeenCalled();
      expect(env.location.href).toBe(invalidUrl);
      expect(parseBootQuery(env.location.search).explicitSeed).toBeNull();
    }
  });

  it('never modifies URL in preview mode (?preview=battle&seed=20270187)', () => {
    const env = installFakeBrowserWindow(
      'http://127.0.0.1:16780/?preview=battle&seed=20270187#view',
    );
    activeCleanups.push(env.restore);

    const scene = new ExploreScene();
    activeCleanups.push(() => scene.dispose());
    const access = scene as unknown as ExploreSceneTestAccess;

    expect(access.isPreview).toBe(true);
    access.handleRestartRequest(20270188);
    access.launchHubRun({ seedOverride: 20270188 });

    expect(env.history.replaceState).not.toHaveBeenCalled();
    expect(env.history.pushState).not.toHaveBeenCalled();
    expect(env.location.href).toBe('http://127.0.0.1:16780/?preview=battle&seed=20270187#view');
  });

  it('completes [R] restart cleanly even when history.replaceState throws SecurityError', () => {
    const env = installFakeBrowserWindow('http://127.0.0.1:16780/?seed=20270187', {
      replaceStateImpl: () => {
        throw new DOMException('Sandboxed frame cannot replaceState', 'SecurityError');
      },
    });
    activeCleanups.push(env.restore);

    const scene = new ExploreScene();
    activeCleanups.push(() => scene.dispose());
    const access = scene as unknown as ExploreSceneTestAccess;

    expect(access.runState?.seed).toBe(20270187);
    expect(() =>
      access.handleKeyDown({
        code: 'KeyR',
        key: 'r',
        repeat: false,
        preventDefault: vi.fn(),
      }),
    ).not.toThrow();

    expect(access.runState?.seed).toBe(20270188);
    expect(env.history.replaceState).toHaveBeenCalledTimes(1);
  });
});

describe('R149 Track C: Static hygiene & ExploreScene protected anchors guard', () => {
  it('preserves all 14 ExploreScene protected anchors, zero literal star chars, and zero deep sim imports', () => {
    const helpersPath = path.resolve(process.cwd(), 'src/scenes/exploreSceneHelpers.ts');
    const scenePath = path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts');
    const testPath = path.resolve(process.cwd(), 'tests/r149-restart-seed-url-sync.test.ts');

    const helpersSrc = fs.readFileSync(helpersPath, 'utf8');
    const sceneSrc = fs.readFileSync(scenePath, 'utf8');
    const testSrc = fs.readFileSync(testPath, 'utf8');

    const literalStar = '\u2605';
    expect(helpersSrc).not.toContain(literalStar);
    expect(sceneSrc).not.toContain(literalStar);
    expect(testSrc).not.toContain(literalStar);

    expect(helpersSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);
    expect(sceneSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);

    expect(sceneSrc).toContain('mono12WidthCache.clear()');
    expect(sceneSrc).toContain('stageTextWidthCache.clear()');
    expect(sceneSrc).toContain('foeTrailHpByUid.clear()');
    expect(sceneSrc).toContain('foeTrailToneByUid.clear()');
    expect(sceneSrc).toContain('boundOutroUnitIds.clear()');
    expect(sceneSrc).toContain('railSpriteCache.clear()');
    expect(sceneSrc).toContain('altarBurst');
    expect(sceneSrc).toContain('lastResolvedBattleRef = null');
    expect(sceneSrc).not.toContain('secretRoomMode === false');
    expect(sceneSrc).toContain('this.vfx.clear(true);');
    expect(sceneSrc).toContain("window.removeEventListener('contextmenu', this.handleWindowBlur)");
    expect(sceneSrc).toContain('chronicleModal?.destroy()');
    expect(sceneSrc.match(/(?<!\bslot)\.width = 0/g)).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height = 0/g)).toHaveLength(1);
  });
});
