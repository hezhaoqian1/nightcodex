import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
export const DEFAULT_VITE_PORT = 16788;

export function resolveTmpRoot(): string {
  const envRoot = process.env.PLAYTEST_TMP_ROOT?.trim();
  if (envRoot !== undefined && envRoot.length > 0) {
    return path.resolve(envRoot);
  }
  const preferredRoot = 'D:\\learn-data';
  if (fs.existsSync(preferredRoot)) {
    return path.join(preferredRoot, '.tmp');
  }
  return os.tmpdir();
}

export const DEFAULT_TMP_ROOT = resolveTmpRoot();

export const CANONICAL_MIN_60HZ = 50;
export const LOW_HZ_NON_COMPARABLE_TAG = '[LOW-HZ / NON-COMPARABLE WITH 60Hz]';
export const SHOTS_ON_NON_COMPARABLE_TAG = '[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]';

export function effectiveHzFromMedianMs(medianMs: number): number {
  // Aligns with probe.ts (1296/3093/3722): medianMs <= 0.5ms is unmeasured (0Hz),
  // and subnormal values that overflow 1000 / medianMs to Infinity fail closed to 0Hz.
  if (!Number.isFinite(medianMs) || medianMs <= 0.5) {
    return 0;
  }
  const rawHz = 1000 / medianMs;
  if (!Number.isFinite(rawHz)) {
    return 0;
  }
  return Math.max(1, Math.round(rawHz));
}

export function isLowHzMedianMs(medianMs: number): boolean {
  const hz = effectiveHzFromMedianMs(medianMs);
  return hz > 0 && hz < CANONICAL_MIN_60HZ;
}

export function resolveEffectiveMeasuredHz(fp: {
  readonly medianMs?: number;
  readonly effectiveHz?: number;
}): number {
  try {
    if (typeof fp !== 'object' || fp === null || Array.isArray(fp)) {
      return 0;
    }
    const rawEffectiveHz = fp.effectiveHz;
    const rawMedianMs = fp.medianMs;
    const hasExplicitEffectiveHz = rawEffectiveHz !== undefined;
    const effectiveHzValid =
      typeof rawEffectiveHz === 'number' && Number.isFinite(rawEffectiveHz) && rawEffectiveHz > 0;
    const reportedHz = effectiveHzValid ? Math.max(1, Math.round(rawEffectiveHz)) : 0;
    if (rawMedianMs !== undefined) {
      const hzFromMedian = effectiveHzFromMedianMs(rawMedianMs);
      if (hzFromMedian <= 0) {
        return 0;
      }
      if (hasExplicitEffectiveHz && !effectiveHzValid) {
        // [R60-5] Preserve low-Hz (<50Hz) degradation signal from medianMs (e.g. 41.7ms -> 24Hz),
        // but NEVER fabricate canonical >=50Hz (60Hz) when effectiveHz is explicitly 0/NaN/negative.
        return hzFromMedian < CANONICAL_MIN_60HZ ? hzFromMedian : 0;
      }
      return reportedHz > 0 ? Math.min(hzFromMedian, reportedHz) : hzFromMedian;
    }
    return reportedHz;
  } catch {
    return 0;
  }
}

export function isLowHzFramePacing(fp: {
  readonly medianMs?: number;
  readonly effectiveHz?: number;
}): boolean {
  try {
    if (typeof fp !== 'object' || fp === null || Array.isArray(fp)) {
      return false;
    }
    const rawMedianMs = fp.medianMs;
    const rawEffectiveHz = fp.effectiveHz;
    if (typeof rawMedianMs === 'number' && isLowHzMedianMs(rawMedianMs)) {
      return true;
    }
    const hz = resolveEffectiveMeasuredHz({
      ...(rawMedianMs !== undefined ? { medianMs: rawMedianMs } : {}),
      ...(rawEffectiveHz !== undefined ? { effectiveHz: rawEffectiveHz } : {}),
    });
    return hz > 0 && hz < CANONICAL_MIN_60HZ;
  } catch {
    return false;
  }
}

export function formatGitShaWithDirty(sha: string, porcelainOutput: string): string {
  const cleanSha = sha.trim().length > 0 ? sha.trim() : 'unknown';
  if (cleanSha === 'unknown') {
    return cleanSha;
  }
  return porcelainOutput.trim().length > 0 ? `${cleanSha}-dirty` : cleanSha;
}

export interface PlaytestEnvironmentInfo {
  readonly gitSha: string;
  readonly chromeVersion: string;
  readonly gpuDisabled: boolean;
  readonly rendererMode: 'software-60hz' | 'hardware-gpu';
  readonly viewport: string;
  readonly devicePixelRatio: number;
  readonly measuredHz?: number;
  readonly lowHzWarning?: string;
}

export function attachMeasuredHzToEnvironment(
  env: PlaytestEnvironmentInfo,
  measuredHz: number | null | undefined,
): PlaytestEnvironmentInfo {
  if (
    measuredHz === null ||
    measuredHz === undefined ||
    !Number.isFinite(measuredHz) ||
    measuredHz <= 0
  ) {
    return env;
  }
  const roundedHz = Math.max(1, Math.round(measuredHz));
  const base: PlaytestEnvironmentInfo = {
    gitSha: env.gitSha,
    chromeVersion: env.chromeVersion,
    gpuDisabled: env.gpuDisabled,
    rendererMode: env.rendererMode,
    viewport: env.viewport,
    devicePixelRatio: env.devicePixelRatio,
    measuredHz: roundedHz,
  };
  if (roundedHz < CANONICAL_MIN_60HZ) {
    return {
      ...base,
      lowHzWarning: `gpuDisabled=${String(env.gpuDisabled)} (${env.rendererMode}) measured ${roundedHz}Hz < ${CANONICAL_MIN_60HZ}Hz ${LOW_HZ_NON_COMPARABLE_TAG}`,
    };
  }
  return base;
}

export function resolvePlaytestEnvironment(options: {
  readonly repoRoot: string;
  readonly chromeVersion: string;
  readonly gpuDisabled: boolean;
  readonly viewport?: string;
  readonly devicePixelRatio?: number;
}): PlaytestEnvironmentInfo {
  let gitSha = 'unknown';
  try {
    const out = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: options.repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
    if (out.length > 0) {
      let porcelain = '';
      try {
        porcelain = execFileSync('git', ['status', '--porcelain'], {
          cwd: options.repoRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        });
      } catch {
        porcelain = '';
      }
      gitSha = formatGitShaWithDirty(out, porcelain);
    }
  } catch {
    gitSha = 'unknown';
  }
  return {
    gitSha,
    chromeVersion: options.chromeVersion.trim().length > 0 ? options.chromeVersion.trim() : 'unknown',
    gpuDisabled: options.gpuDisabled,
    rendererMode: options.gpuDisabled ? 'software-60hz' : 'hardware-gpu',
    viewport: options.viewport ?? '1280x720',
    devicePixelRatio: options.devicePixelRatio ?? 1,
  };
}

export interface ViteServerHandle {
  readonly url: string;
  readonly port: number;
  readonly pid: number | undefined;
  stop(): Promise<void>;
}

export interface ManagedChromeHandle {
  readonly wsUrl: string;
  readonly debugPort: number;
  readonly chromeVersion: string;
  readonly gpuDisabled: boolean;
  readonly profileDir: string;
  readonly pid: number | undefined;
  readonly browser: CdpBrowserClient;
  close(): Promise<void>;
}

export interface KeyDescriptor {
  readonly key: string;
  readonly code: string;
  readonly windowsVirtualKeyCode: number;
  readonly text?: string;
}

const KEY_DESCRIPTORS: Readonly<Record<string, KeyDescriptor>> = {
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Digit0: { key: '0', code: 'Digit0', windowsVirtualKeyCode: 48, text: '0' },
  Digit1: { key: '1', code: 'Digit1', windowsVirtualKeyCode: 49, text: '1' },
  Digit2: { key: '2', code: 'Digit2', windowsVirtualKeyCode: 50, text: '2' },
  Digit3: { key: '3', code: 'Digit3', windowsVirtualKeyCode: 51, text: '3' },
  KeyB: { key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66, text: 'b' },
  KeyC: { key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, text: 'c' },
  KeyE: { key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69, text: 'e' },
  KeyF: { key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, text: 'f' },
  KeyH: { key: 'h', code: 'KeyH', windowsVirtualKeyCode: 72, text: 'h' },
  KeyI: { key: 'i', code: 'KeyI', windowsVirtualKeyCode: 73, text: 'i' },
  KeyJ: { key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74, text: 'j' },
  KeyK: { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, text: 'k' },
  KeyL: { key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76, text: 'l' },
  KeyM: { key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77, text: 'm' },
  KeyP: { key: 'p', code: 'KeyP', windowsVirtualKeyCode: 80, text: 'p' },
  KeyQ: { key: 'q', code: 'KeyQ', windowsVirtualKeyCode: 81, text: 'q' },
  KeyR: { key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82, text: 'r' },
  KeyS: { key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, text: 's' },
  KeyT: { key: 't', code: 'KeyT', windowsVirtualKeyCode: 84, text: 't' },
};

export function resolveKeyDescriptor(keyName: string): KeyDescriptor | null {
  return Object.prototype.hasOwnProperty.call(KEY_DESCRIPTORS, keyName)
    ? (KEY_DESCRIPTORS[keyName] ?? null)
    : null;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

async function assertPortAvailable(port: number): Promise<void> {
  // 1. Active TCP connect check: catches listeners bound on 0.0.0.0 / wildcard on Windows,
  //    where binding 127.0.0.1 exclusively can otherwise succeed alongside a wildcard listener.
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const done = (err?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      sock.removeAllListeners();
      sock.destroy();
      if (err !== undefined) {
        reject(err);
      } else {
        resolve();
      }
    };
    sock.setTimeout(250);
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

  // 2. Exclusive bind check on 127.0.0.1.
  await new Promise<void>((resolve, reject) => {
    const probeServer = net.createServer();
    probeServer.unref();
    probeServer.once('error', (err: NodeJS.ErrnoException) => {
      const code = err.code ?? 'UNKNOWN';
      reject(
        new Error(
          `Port ${port} on 127.0.0.1 is already in use (${code}); refusing to attach to an existing server.`,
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
}

export async function killProcessTree(proc: ChildProcess | null): Promise<void> {
  if (proc === null) {
    return;
  }
  const pid = proc.pid;

  if (process.platform === 'win32') {
    if (pid !== undefined) {
      // On Windows, proc.kill('SIGTERM') only terminates the root PID and orphans child processes
      // (Chrome renderer/gpu/crashpad or Vite's esbuild). Always reap the full process tree directly.
      try {
        execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        // Process tree may have already exited.
      }
      const hardDeadline = Date.now() + 1500;
      while (Date.now() < hardDeadline) {
        if (!isProcessAlive(pid)) {
          return;
        }
        await sleep(50);
      }
    }
    return;
  }

  if (proc.exitCode === null && proc.signalCode === null) {
    try {
      proc.kill('SIGTERM');
    } catch {
      // Process may have already exited.
    }
    const deadline = Date.now() + 1200;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null || proc.signalCode !== null || (pid !== undefined && !isProcessAlive(pid))) {
        return;
      }
      await sleep(50);
    }
  }

  if (pid !== undefined && isProcessAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already exited.
    }
    const hardDeadline = Date.now() + 1500;
    while (Date.now() < hardDeadline) {
      if (!isProcessAlive(pid)) {
        return;
      }
      await sleep(50);
    }
  }
}

export async function removeDirWithRetry(dirPath: string, retries = 15, delayMs = 150): Promise<void> {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (!fs.existsSync(dirPath)) {
      return;
    }
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch {
      if (attempt < retries) {
        await sleep(delayMs);
      }
    }
  }
  if (fs.existsSync(dirPath)) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') {
        throw err;
      }
    }
  }
}

export async function startViteServer(options: {
  readonly repoRoot: string;
  readonly port?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<ViteServerHandle> {
  const port = options.port ?? DEFAULT_VITE_PORT;
  const timeoutMs = options.timeoutMs ?? 20000;
  const viteBin = path.resolve(options.repoRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) {
    throw new Error(`Vite binary not found at ${viteBin}`);
  }
  if (options.signal?.aborted) {
    throw new Error('Vite startup aborted before spawn');
  }

  // Verify the port is not already bound before spawning Vite to prevent attaching to a stale server.
  await assertPortAvailable(port);

  const logs: string[] = [];
  let stdoutAcc = '';
  let viteReadyLineSeen = false;
  const localPortPattern = new RegExp(`Local:\\s+http://[^\\s]*:${port}\\b`);

  const child = spawn(
    process.execPath,
    [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: options.repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );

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
    if (isStdout && !viteReadyLineSeen) {
      stdoutAcc += stripAnsi(text);
      if (stdoutAcc.length > 8192) {
        stdoutAcc = stdoutAcc.slice(-4096);
      }
      if (stdoutAcc.includes(`127.0.0.1:${port}`) || localPortPattern.test(stdoutAcc)) {
        viteReadyLineSeen = true;
      }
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
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (options.signal?.aborted) {
        throw new Error(`Vite startup aborted on port ${port}`);
      }
      if (spawnState.error !== null) {
        throw new Error(`Failed to spawn Vite on port ${port}: ${spawnState.error.message}`);
      }
      if (exitedEarly || child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Vite exited early with code ${String(exitCode ?? child.exitCode)} on port ${port}.\n${logs.join('')}`,
        );
      }
      if (viteReadyLineSeen) {
        try {
          const fetchSignal =
            options.signal !== undefined
              ? AbortSignal.any([AbortSignal.timeout(1000), options.signal])
              : AbortSignal.timeout(1000);
          const res = await fetch(url, { signal: fetchSignal });
          if (
            res.ok &&
            !exitedEarly &&
            child.exitCode === null &&
            child.signalCode === null &&
            !options.signal?.aborted
          ) {
            return {
              url,
              port,
              pid: child.pid,
              stop,
            };
          }
        } catch {
          // Server still initializing socket after printing banner.
        }
      }
      await sleep(100);
    }

    throw new Error(`Timed out waiting for Vite on ${url} after ${timeoutMs}ms.\n${logs.join('')}`);
  } catch (err) {
    try {
      await stop();
    } catch {
      // Preserve original startup error.
    }
    throw err;
  }
}

interface PendingCommand {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly method: string;
}

interface CdpMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string; readonly data?: string };
  readonly sessionId?: string;
}

export type CdpEventListener = (params: Record<string, unknown>) => void;

export class CdpBrowserClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<number, PendingCommand>();
  private readonly listeners = new Map<string, Set<CdpEventListener>>();
  private readonly closeListeners = new Set<() => void>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener('message', (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data);
      let msg: CdpMessage;
      try {
        msg = JSON.parse(raw) as CdpMessage;
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (entry === undefined) {
          return;
        }
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error !== undefined) {
          entry.reject(
            new Error(
              `CDP ${entry.method} failed (${msg.error.code ?? 'err'}): ${msg.error.message ?? 'unknown'}`,
            ),
          );
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }

      if (typeof msg.method === 'string') {
        const scopedKey = `${msg.sessionId ?? ''}::${msg.method}`;
        const handlers = this.listeners.get(scopedKey);
        if (handlers !== undefined) {
          for (const fn of handlers) {
            fn(msg.params ?? {});
          }
        }
      }
    });

    this.ws.addEventListener('close', () => {
      this.handleSocketClosed();
    });
  }

  private handleSocketClosed(): void {
    this.closed = true;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`CDP socket closed while awaiting ${entry.method}`));
      this.pending.delete(id);
    }
    this.listeners.clear();
    if (this.closeListeners.size > 0) {
      const callbacks = [...this.closeListeners];
      this.closeListeners.clear();
      for (const cb of callbacks) {
        cb();
      }
    }
  }

  public onClose(listener: () => void): () => void {
    if (this.closed) {
      queueMicrotask(listener);
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  public static async connect(
    wsUrl: string,
    timeoutMs = 10000,
    signal?: AbortSignal,
  ): Promise<CdpBrowserClient> {
    if (signal?.aborted) {
      throw new Error(`Aborted before connecting to CDP WebSocket ${wsUrl}`);
    }
    return new Promise<CdpBrowserClient>((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      const finish = (cb: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (signal !== undefined) {
          signal.removeEventListener('abort', onAbort);
        }
        cb();
      };
      const onAbort = (): void => {
        finish(() => {
          try {
            ws.close();
          } catch {
            // Ignore close error on abort.
          }
          reject(new Error(`Aborted while connecting to CDP WebSocket ${wsUrl}`));
        });
      };
      const timer = setTimeout(() => {
        finish(() => {
          try {
            ws.close();
          } catch {
            // Ignore close error on timeout.
          }
          reject(new Error(`Timed out connecting to CDP WebSocket ${wsUrl}`));
        });
      }, timeoutMs);

      if (signal !== undefined) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      ws.addEventListener(
        'open',
        () => {
          finish(() => resolve(new CdpBrowserClient(ws)));
        },
        { once: true },
      );

      ws.addEventListener(
        'error',
        () => {
          finish(() => reject(new Error(`Failed to connect to CDP WebSocket ${wsUrl}`)));
        },
        { once: true },
      );
    });
  }

  public send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    timeoutMs = 15000,
  ): Promise<Record<string, unknown>> {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Cannot send CDP ${method}: WebSocket not open`));
    }
    const id = this.nextId++;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      const payload: Record<string, unknown> = { id, method };
      if (params !== undefined) {
        payload.params = params;
      }
      if (sessionId !== undefined) {
        payload.sessionId = sessionId;
      }
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public on(method: string, listener: CdpEventListener, sessionId = ''): () => void {
    const key = `${sessionId}::${method}`;
    let set = this.listeners.get(key);
    if (set === undefined) {
      set = new Set<CdpEventListener>();
      this.listeners.set(key, set);
    }
    set.add(listener);
    return () => {
      const cur = this.listeners.get(key);
      if (cur !== undefined) {
        cur.delete(listener);
        if (cur.size === 0) {
          this.listeners.delete(key);
        }
      }
    };
  }

  public async createIsolatedPage(options?: {
    readonly width?: number;
    readonly height?: number;
  }): Promise<CdpPage> {
    const width = options?.width ?? 1280;
    const height = options?.height ?? 720;
    const ctxRes = await this.send('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    const browserContextId = String(ctxRes.browserContextId ?? '');
    if (browserContextId.length === 0) {
      throw new Error('Target.createBrowserContext did not return browserContextId');
    }

    try {
      const targetRes = await this.send('Target.createTarget', {
        url: 'about:blank',
        width,
        height,
        browserContextId,
      });
      const targetId = String(targetRes.targetId ?? '');
      if (targetId.length === 0) {
        throw new Error('Target.createTarget did not return targetId');
      }

      const attachRes = await this.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      const sessionId = String(attachRes.sessionId ?? '');
      if (sessionId.length === 0) {
        throw new Error('Target.attachToTarget did not return sessionId');
      }

      const page = new CdpPage(this, browserContextId, targetId, sessionId);
      await page.init(width, height);
      return page;
    } catch (err) {
      try {
        await this.send('Target.disposeBrowserContext', { browserContextId });
      } catch {
        // Best-effort cleanup.
      }
      throw err;
    }
  }

  public closeSocket(): void {
    this.handleSocketClosed();
    try {
      this.ws.close();
    } catch {
      // Ignore already closed socket.
    }
  }
}

export interface BrowserErrorEvent {
  readonly source:
    | 'runtime-exception'
    | 'console-error'
    | 'log-error'
    | 'window-error'
    | 'unhandledrejection'
    | 'probe-error';
  readonly message: string;
  readonly detail?: string;
  readonly timestampMs: number;
}

export class CdpPage {
  private readonly browser: CdpBrowserClient;
  public readonly browserContextId: string;
  public readonly targetId: string;
  public readonly sessionId: string;
  private readonly unsubscribers: (() => void)[] = [];
  private readonly cdpErrors: BrowserErrorEvent[] = [];
  private readonly cdpWarnings: BrowserErrorEvent[] = [];
  private closed = false;

  constructor(
    browser: CdpBrowserClient,
    browserContextId: string,
    targetId: string,
    sessionId: string,
  ) {
    this.browser = browser;
    this.browserContextId = browserContextId;
    this.targetId = targetId;
    this.sessionId = sessionId;
  }

  public async init(width: number, height: number): Promise<void> {
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await this.send('Page.bringToFront');

    this.unsubscribers.push(
      this.on('Runtime.exceptionThrown', (params) => {
        const details = params.exceptionDetails as
          | {
              readonly text?: string;
              readonly exception?: {
                readonly type?: string;
                readonly subtype?: string;
                readonly description?: string;
                readonly value?: unknown;
              };
              readonly url?: string;
              readonly lineNumber?: number;
            }
          | undefined;
        const excObj = details?.exception;
        let msg: string;
        if (typeof excObj?.description === 'string' && excObj.description.length > 0) {
          msg = excObj.description;
        } else if (excObj !== undefined && 'value' in excObj) {
          msg = String(excObj.value);
        } else if (excObj?.subtype === 'null') {
          msg = 'null';
        } else if (excObj?.type === 'undefined') {
          msg = 'undefined';
        } else {
          msg = details?.text ?? 'Uncaught runtime exception';
        }
        const loc =
          details?.url !== undefined
            ? `${details.url}:${String(details.lineNumber ?? 0)}`
            : undefined;
        this.cdpErrors.push({
          source: 'runtime-exception',
          message: msg,
          ...(loc !== undefined ? { detail: loc } : {}),
          timestampMs: Date.now(),
        });
      }),
    );

    this.unsubscribers.push(
      this.on('Runtime.consoleAPICalled', (params) => {
        if (params.type !== 'error') {
          return;
        }
        const args = Array.isArray(params.args)
          ? (params.args as ReadonlyArray<{
              readonly description?: string;
              readonly value?: unknown;
            }>)
          : [];
        const text = args
          .map((a) => (a.description !== undefined ? a.description : String(a.value ?? '')))
          .filter((s) => s.length > 0)
          .join(' ');
        this.cdpErrors.push({
          source: 'console-error',
          message: text.length > 0 ? text : 'console.error called',
          timestampMs: Date.now(),
        });
      }),
    );

    this.unsubscribers.push(
      this.on('Log.entryAdded', (params) => {
        const entry = params.entry as
          | {
              readonly level?: string;
              readonly source?: string;
              readonly text?: string;
              readonly url?: string;
            }
          | undefined;
        if (entry?.level !== 'error') {
          return;
        }
        const detailParts: string[] = [];
        if (entry.source !== undefined) detailParts.push(`source=${entry.source}`);
        if (entry.url !== undefined) detailParts.push(`url=${entry.url}`);
        const text = entry.text ?? 'Browser log error';
        const isFavicon404 =
          entry.source === 'network' &&
          typeof entry.url === 'string' &&
          entry.url.endsWith('/favicon.ico') &&
          text.includes('404');
        const evt: BrowserErrorEvent = {
          source: 'log-error',
          message: text,
          ...(detailParts.length > 0 ? { detail: detailParts.join(' ') } : {}),
          timestampMs: Date.now(),
        };
        if (isFavicon404) {
          this.cdpWarnings.push(evt);
        } else {
          this.cdpErrors.push(evt);
        }
      }),
    );
  }

  public getCdpErrors(): readonly BrowserErrorEvent[] {
    return this.cdpErrors;
  }

  public getCdpWarnings(): readonly BrowserErrorEvent[] {
    return this.cdpWarnings;
  }

  public send(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 15000,
  ): Promise<Record<string, unknown>> {
    return this.browser.send(method, params, this.sessionId, timeoutMs);
  }

  public on(method: string, listener: CdpEventListener): () => void {
    return this.browser.on(method, listener, this.sessionId);
  }

  public async addScriptOnNewDocument(source: string): Promise<void> {
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source });
  }

  public async setReducedMotionMedia(reduced: boolean): Promise<void> {
    await this.send('Emulation.setEmulatedMedia', {
      features: [
        {
          name: 'prefers-reduced-motion',
          value: reduced ? 'reduce' : 'no-preference',
        },
      ],
    });
  }

  public async navigate(url: string, timeoutMs = 15000): Promise<void> {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let onLoadResolve: (() => void) | null = null;
    let onTimeoutReject: ((err: Error) => void) | null = null;
    const loadPromise = new Promise<void>((resolve, reject) => {
      onLoadResolve = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      onTimeoutReject = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
    });
    // Prevent unhandled rejection if Page.navigate fails before awaiting loadPromise.
    loadPromise.catch(() => {});
    const unsub = this.on('Page.loadEventFired', () => {
      onLoadResolve?.();
    });
    const unsubClose = this.browser.onClose(() => {
      onTimeoutReject?.(new Error(`CDP socket closed while awaiting loadEventFired on ${url}`));
    });
    try {
      const navRes = await this.send('Page.navigate', { url }, timeoutMs);
      if (typeof navRes.errorText === 'string' && navRes.errorText.length > 0) {
        throw new Error(`Navigation to ${url} failed: ${navRes.errorText}`);
      }
      if (!settled) {
        timer = setTimeout(() => {
          onTimeoutReject?.(new Error(`Timed out waiting for loadEventFired on ${url}`));
        }, timeoutMs);
      }
      await loadPromise;
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      unsubClose();
      unsub();
    }
  }

  public async reload(timeoutMs = 15000): Promise<void> {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let onLoadResolve: (() => void) | null = null;
    let onTimeoutReject: ((err: Error) => void) | null = null;
    const loadPromise = new Promise<void>((resolve, reject) => {
      onLoadResolve = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      onTimeoutReject = (err: Error) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
    });
    loadPromise.catch(() => {});
    const unsub = this.on('Page.loadEventFired', () => {
      onLoadResolve?.();
    });
    const unsubClose = this.browser.onClose(() => {
      onTimeoutReject?.(new Error('CDP socket closed while awaiting loadEventFired after Page.reload'));
    });
    try {
      await this.send('Page.reload', { ignoreCache: false }, timeoutMs);
      if (!settled) {
        timer = setTimeout(() => {
          onTimeoutReject?.(new Error(`Timed out waiting for loadEventFired after Page.reload`));
        }, timeoutMs);
      }
      await loadPromise;
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      unsubClose();
      unsub();
    }
  }

  public async evaluate<T>(expression: string, awaitPromise = false): Promise<T> {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    const exc = res.exceptionDetails as
      | { readonly text?: string; readonly exception?: { readonly description?: string } }
      | undefined;
    if (exc !== undefined) {
      throw new Error(
        `Runtime.evaluate exception: ${exc.exception?.description ?? exc.text ?? 'unknown'}`,
      );
    }
    const result = res.result as { readonly value?: T } | undefined;
    return result?.value as T;
  }

  public async keyDown(code: string, autoRepeat = false): Promise<void> {
    const desc = KEY_DESCRIPTORS[code];
    if (desc === undefined) {
      throw new Error(`Unsupported key code: ${code}`);
    }
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.windowsVirtualKeyCode,
      nativeVirtualKeyCode: desc.windowsVirtualKeyCode,
      autoRepeat,
      ...(desc.text !== undefined ? { text: desc.text, unmodifiedText: desc.text } : {}),
    });
  }

  public async keyUp(code: string): Promise<void> {
    const desc = KEY_DESCRIPTORS[code];
    if (desc === undefined) {
      throw new Error(`Unsupported key code: ${code}`);
    }
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: desc.key,
      code: desc.code,
      windowsVirtualKeyCode: desc.windowsVirtualKeyCode,
      nativeVirtualKeyCode: desc.windowsVirtualKeyCode,
    });
  }

  public async pressKey(code: string): Promise<void> {
    // Pipeline keyDown + keyUp back-to-back on the ordered CDP WebSocket without waiting
    // for keyDown's round-trip ACK so transient screenshot/CPU latency can never let
    // ExploreScene's 140ms heldMoveCooldownSec timer fire a phantom second step.
    await Promise.all([this.keyDown(code, false), this.keyUp(code)]);
  }

  /**
   * Waits for one animation frame + trailing macrotask so Phaser 3.90's `POST_STEP`
   * (`KeyboardManager.postUpdate()`) flushes its internal event queue before the next keypress.
   * Without this frame boundary, queuing >= 3 keyboard events in a single frame causes
   * Phaser 3.90 `KeyboardManager.postUpdate()` to replay earlier key events on the next step.
   */
  public async waitAnimationFrame(): Promise<void> {
    await this.evaluate<void>(
      'new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))',
      true,
    );
  }

  public async moveMouseTo(x: number, y: number): Promise<void> {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(x),
      y: Math.round(y),
      button: 'none',
    });
  }

  public async clickAt(x: number, y: number): Promise<void> {
    const cx = Math.round(x);
    const cy = Math.round(y);
    await this.moveMouseTo(cx, cy);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: cx,
      y: cy,
      button: 'left',
      clickCount: 1,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: cx,
      y: cy,
      button: 'left',
      clickCount: 1,
    });
  }

  public async clickSelector(selector: string): Promise<boolean> {
    const rect = await this.evaluate<{ readonly x: number; readonly y: number } | null>(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        let r = el.getBoundingClientRect();
        if (
          r.width > 0 &&
          r.height > 0 &&
          (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) &&
          typeof el.scrollIntoView === 'function'
        ) {
          el.scrollIntoView({ block: 'center', inline: 'center' });
          r = el.getBoundingClientRect();
        }
        if (r.width <= 0 || r.height <= 0) return null;
        return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
      })()`,
    );
    if (rect === null) {
      return false;
    }
    await this.clickAt(rect.x, rect.y);
    return true;
  }

  public async captureScreenshot(filePath: string): Promise<void> {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    const b64 = typeof res.data === 'string' ? res.data : '';
    if (b64.length === 0) {
      throw new Error(`Page.captureScreenshot returned empty data for ${filePath}`);
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;
    try {
      await this.browser.send('Target.closeTarget', { targetId: this.targetId });
    } catch {
      // Ignore if target already closed.
    }
    try {
      await this.browser.send('Target.disposeBrowserContext', {
        browserContextId: this.browserContextId,
      });
    } catch {
      // Ignore if context already disposed.
    }
  }
}

export function buildManagedChromeSpawnOptions(): {
  readonly stdio: ['ignore', 'ignore', 'pipe'];
  readonly windowsHide: true;
} {
  // [QA-R58-2 / R59-5] Do not leave child.stdout piped and unconsumed (Windows 4KB pipe deadlock).
  return {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  };
}

export async function launchManagedChrome(options?: {
  readonly chromePath?: string;
  readonly tmpRoot?: string;
  readonly disableGpu?: boolean;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<ManagedChromeHandle> {
  const chromePath = options?.chromePath ?? process.env.CHROME_PATH ?? DEFAULT_CHROME_PATH;
  if (!fs.existsSync(chromePath)) {
    throw new Error(`Chrome executable not found at ${chromePath}`);
  }
  if (options?.signal?.aborted) {
    throw new Error('Chrome launch aborted before spawn');
  }
  const tmpRoot = options?.tmpRoot ?? resolveTmpRoot();
  const disableGpu = options?.disableGpu ?? true;
  const timeoutMs = options?.timeoutMs ?? 20000;

  fs.mkdirSync(tmpRoot, { recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const profileDir = path.join(tmpRoot, `playtest-chrome-${suffix}`);
  fs.mkdirSync(profileDir, { recursive: true });

  const args = [
    '--headless=new',
    // Decouple headless BeginFrame from non-60Hz Windows host displays (e.g. 24Hz RTX/virtual monitors)
    // so software compositor runs at canonical 60Hz (~16.7ms) unless --gpu is explicitly requested.
    ...(disableGpu ? ['--disable-gpu'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--window-size=1280,720',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-ipc-flooding-protection',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--disable-features=Translate,OptimizationHints,MediaRouter',
    '--disable-extensions',
    '--disable-sync',
    '--disable-component-update',
    'about:blank',
  ];

  let child: ChildProcess | null = null;
  let browserClient: CdpBrowserClient | null = null;
  let cleanupPromise: Promise<void> | null = null;
  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== null) {
      return cleanupPromise;
    }
    cleanupPromise = (async () => {
      if (browserClient !== null) {
        try {
          await browserClient.send('Browser.close', undefined, undefined, 2500);
        } catch {
          // Fallback to process termination below.
        }
        browserClient.closeSocket();
        browserClient = null;

        // Allow up to 1500ms for graceful Chrome shutdown before forcing tree termination.
        if (child !== null) {
          const graceDeadline = Date.now() + 1500;
          while (Date.now() < graceDeadline) {
            if (
              (child.exitCode !== null || child.signalCode !== null) &&
              (child.pid === undefined || !isProcessAlive(child.pid))
            ) {
              break;
            }
            await sleep(50);
          }
        }
      }
      // On Windows, killProcessTree always runs `taskkill /F /T /PID` to reap any lingering child processes.
      await killProcessTree(child);
      await removeDirWithRetry(profileDir);
    })();
    return cleanupPromise;
  };

  try {
    child = spawn(chromePath, args, buildManagedChromeSpawnOptions());

    const spawnState: { error: Error | null } = { error: null };
    child.once('error', (err) => {
      spawnState.error = err;
    });

    const stderrLines: string[] = [];
    let stderrBuffer = '';
    let discoveredWsUrl: string | null = null;
    let exitedEarly = false;
    let exitCode: number | null = null;

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderrLines.push(text);
      if (stderrLines.length > 60) {
        stderrLines.shift();
      }
      if (discoveredWsUrl === null) {
        stderrBuffer += text;
        if (stderrBuffer.length > 8192) {
          stderrBuffer = stderrBuffer.slice(-4096);
        }
        const match = /DevTools listening on (ws:\/\/[^\s]+)\s/.exec(stderrBuffer);
        if (match?.[1] !== undefined) {
          discoveredWsUrl = match[1];
        }
      }
    });

    child.once('exit', (code) => {
      exitedEarly = true;
      exitCode = code;
    });

    const portFile = path.join(profileDir, 'DevToolsActivePort');
    const deadline = Date.now() + timeoutMs;
    while (discoveredWsUrl === null && Date.now() < deadline) {
      if (options?.signal?.aborted) {
        throw new Error('Chrome launch aborted while discovering DevTools URL');
      }
      if (spawnState.error !== null) {
        throw new Error(`Failed to spawn Chrome: ${spawnState.error.message}`);
      }
      if (exitedEarly) {
        throw new Error(
          `Chrome exited early with code ${String(exitCode)}.\n${stderrLines.join('')}`,
        );
      }
      if (fs.existsSync(portFile)) {
        try {
          const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
          const rawPort = lines[0]?.trim() ?? '';
          const rawPath = lines[1]?.trim() ?? '';
          const portNum = Number.parseInt(rawPort, 10);
          if (Number.isInteger(portNum) && portNum > 0 && rawPath.startsWith('/')) {
            discoveredWsUrl = `ws://127.0.0.1:${portNum}${rawPath}`;
            break;
          }
        } catch {
          // File may still be flushing.
        }
      }
      await sleep(60);
    }

    if (discoveredWsUrl === null) {
      throw new Error(
        `Timed out discovering Chrome DevTools URL after ${timeoutMs}ms.\n${stderrLines.join('')}`,
      );
    }

    const parsedUrl = new URL(discoveredWsUrl);
    const debugPort = Number.parseInt(parsedUrl.port, 10);
    let chromeVersion = 'unknown';
    if (Number.isInteger(debugPort) && debugPort > 0) {
      try {
        const versionSignal =
          options?.signal !== undefined
            ? AbortSignal.any([AbortSignal.timeout(2000), options.signal])
            : AbortSignal.timeout(2000);
        const versionRes = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
          signal: versionSignal,
        });
        if (versionRes.ok) {
          const versionJson = (await versionRes.json()) as { readonly Browser?: unknown };
          if (typeof versionJson.Browser === 'string' && versionJson.Browser.trim().length > 0) {
            chromeVersion = versionJson.Browser.trim();
          }
        }
      } catch {
        // Fallback to 'unknown' if /json/version is unavailable.
      }
    }
    browserClient = await CdpBrowserClient.connect(discoveredWsUrl, 10000, options?.signal);

    if (options?.signal?.aborted) {
      throw new Error('Chrome launch aborted after CDP connect');
    }

    return {
      wsUrl: discoveredWsUrl,
      debugPort,
      chromeVersion,
      gpuDisabled: disableGpu,
      profileDir,
      pid: child.pid,
      browser: browserClient,
      close: cleanup,
    };
  } catch (err) {
    try {
      await cleanup();
    } catch {
      // Preserve the original Chrome launch error if profile cleanup hits EBUSY/EPERM.
    }
    throw err;
  }
}
