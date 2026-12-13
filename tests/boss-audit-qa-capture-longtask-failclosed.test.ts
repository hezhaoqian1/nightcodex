import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  evaluateBossCaptureTelemetryGate,
  type BossCaptureTelemetryInput,
} from '../tools/playtest/boss-capture';
import type { BrowserErrorEvent } from '../tools/playtest/cdp';
import {
  PASSIVE_PROBE_SCRIPT,
  type FramePacingSummary,
  type LongTaskSummary,
} from '../tools/playtest/probe';

function makeCleanFramePacing(overrides?: Partial<FramePacingSummary>): FramePacingSummary {
  return {
    totalFrames: 180,
    medianMs: 16.67,
    effectiveHz: 60,
    maxFrameMs: 18.2,
    p95Ms: 16.8,
    p99Ms: 16.95,
    over20ms: 0,
    over33ms: 0,
    over50ms: 0,
    droppedFramesVsMedian: 0,
    maxExcessOverMedianMs: 1.53,
    bootFrames: 6,
    bootMaxFrameMs: 28.4,
    ...overrides,
  };
}

function makeCleanLongTasks(overrides?: Partial<LongTaskSummary>): LongTaskSummary {
  return {
    supported: true,
    bootCount: 2,
    bootMaxMs: 84.5,
    gameplayCount: 0,
    gameplayMaxMs: 0,
    gameplayTotalMs: 0,
    totalCount: 2,
    maxDurationMs: 84.5,
    ...overrides,
  };
}

function makeCleanTelemetry(
  overrides?: Partial<BossCaptureTelemetryInput>,
): BossCaptureTelemetryInput {
  return {
    errors: [],
    framePacing: makeCleanFramePacing(),
    longTasks: makeCleanLongTasks(),
    resumeTimeoutCount: 0,
    ...overrides,
  };
}

interface SandboxProbeHandle {
  readonly markGameplayReady: () => void;
  readonly getTelemetry: () => {
    readonly errors: readonly BrowserErrorEvent[];
    readonly framePacing: FramePacingSummary;
    readonly longTasks: LongTaskSummary;
    readonly resumeTimeoutCount?: number;
  };
}

function runPassiveProbeInSandbox(
  mode: 'supported' | 'missing' | 'throws',
): ReturnType<SandboxProbeHandle['getTelemetry']> {
  let nowMs = 1000;
  let rafQueue: Array<(ts: number) => void> = [];

  class FakePerformanceObserver {
    private readonly callback: (list: {
      getEntries: () => readonly { startTime: number; duration: number; name?: string }[];
    }) => void;

    constructor(
      cb: (list: {
        getEntries: () => readonly { startTime: number; duration: number; name?: string }[];
      }) => void,
    ) {
      this.callback = cb;
    }

    observe(): void {
      if (mode === 'throws') {
        throw new Error('simulated PerformanceObserver longtask observe failure');
      }
      void this.callback;
    }
  }

  const sandbox: Record<string, unknown> = {
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    document: {
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    performance: {
      now: () => nowMs,
    },
    requestAnimationFrame: (cb: (ts: number) => void): number => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  sandbox.window = sandbox;
  if (mode !== 'missing') {
    sandbox.PerformanceObserver = FakePerformanceObserver;
  }

  vm.runInNewContext(PASSIVE_PROBE_SCRIPT, sandbox);
  const probe = sandbox.__ncPlaytestProbe as SandboxProbeHandle | undefined;
  if (probe === undefined) {
    throw new Error('PASSIVE_PROBE_SCRIPT failed to install __ncPlaytestProbe in sandbox');
  }

  const tickRaf = (deltaMs: number): void => {
    nowMs += deltaMs;
    const batch = rafQueue;
    rafQueue = [];
    for (const cb of batch) {
      cb(nowMs);
    }
  };

  // Boot frames, then mark gameplay ready, then emit clean 60Hz gameplay frames.
  tickRaf(16.67);
  tickRaf(16.67);
  probe.markGameplayReady();
  for (let i = 0; i < 40; i += 1) {
    tickRaf(16.67);
  }
  return probe.getTelemetry();
}

describe('[QA-BossCapture-LongTaskFailOpen][P1] boss-capture telemetry gate fail-closed contract', () => {
  it('1. passes clean canonical (software 60Hz) telemetry when longTasks.supported === true and zero errors', () => {
    const res = evaluateBossCaptureTelemetryGate(makeCleanTelemetry(), { gpu: false });
    expect(res.ok).toBe(true);
    expect(res.p99Pass).toBe(true);
    expect(res.longTaskPass).toBe(true);
    expect(res.longTasksSupported).toBe(true);
    expect(res.gameplayLongTasks).toBe(0);
    expect(res.gameplayLongTaskMaxMs).toBe(0);
    expect(res.resumeTimeoutCount).toBe(0);
    expect(res.consoleErrors).toEqual([]);
    expect(res.pageErrors).toEqual([]);
    expect(res.probeErrors).toEqual([]);
    expect(res.otherErrors).toEqual([]);
    expect(res.telemetryErrors).toEqual([]);
  });

  it('2. passes clean GPU telemetry with relaxed <=100ms frame budget, while still failing closed on unsupported longTasks or probe-error', () => {
    const cleanGpu = makeCleanTelemetry({
      framePacing: makeCleanFramePacing({
        effectiveHz: 30,
        medianMs: 33.33,
        p95Ms: 42,
        p99Ms: 55,
        over50ms: 1,
        maxFrameMs: 78,
      }),
    });
    const passRes = evaluateBossCaptureTelemetryGate(cleanGpu, { gpu: true });
    expect(passRes.ok).toBe(true);
    expect(passRes.p99Pass).toBe(true);
    expect(passRes.longTaskPass).toBe(true);

    const unsupportedGpu = evaluateBossCaptureTelemetryGate(
      {
        ...cleanGpu,
        longTasks: makeCleanLongTasks({ supported: false }),
      },
      { gpu: true },
    );
    expect(unsupportedGpu.ok).toBe(false);
    expect(unsupportedGpu.p99Pass).toBe(false);
    expect(unsupportedGpu.longTaskPass).toBe(false);
    expect(unsupportedGpu.longTasksSupported).toBe(false);

    const probeErrGpu = evaluateBossCaptureTelemetryGate(
      {
        ...cleanGpu,
        errors: [
          {
            source: 'probe-error',
            message: 'PerformanceObserver longtask observe failed: boom',
            timestampMs: 1234,
          },
        ],
      },
      { gpu: true },
    );
    expect(probeErrGpu.ok).toBe(false);
    expect(probeErrGpu.p99Pass).toBe(false);
    expect(probeErrGpu.longTaskPass).toBe(false);
    expect(probeErrGpu.probeErrors).toHaveLength(1);
  });

  it('3. never drops probe-error (and fails closed on unclassified or missing errors array)', () => {
    const probeErr: BrowserErrorEvent = {
      source: 'probe-error',
      message: 'PerformanceObserver unavailable; cannot observe longtask entries',
      timestampMs: 2000,
    };
    const res = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        errors: [probeErr],
      }),
      { gpu: false },
    );
    expect(res.ok).toBe(false);
    expect(res.p99Pass).toBe(false);
    expect(res.longTaskPass).toBe(false);
    expect(res.consoleErrors).toEqual([]);
    expect(res.pageErrors).toEqual([]);
    expect(res.probeErrors).toEqual([probeErr]);
    expect(
      res.telemetryErrors.some(
        (msg) => msg.includes('probe-error') && msg.includes('PerformanceObserver unavailable'),
      ),
    ).toBe(true);

    const unknownSourceRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        errors: [
          {
            source: 'future-telemetry-error',
            message: 'synthetic unclassified error',
            timestampMs: 2001,
          },
        ],
      }),
      { gpu: false },
    );
    expect(unknownSourceRes.ok).toBe(false);
    expect(unknownSourceRes.otherErrors).toHaveLength(1);
    expect(
      unknownSourceRes.telemetryErrors.some((msg) => msg.includes('future-telemetry-error')),
    ).toBe(true);

    const missingErrorsRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({ errors: null }),
      { gpu: false },
    );
    expect(missingErrorsRes.ok).toBe(false);
    expect(missingErrorsRes.p99Pass).toBe(false);
    expect(missingErrorsRes.longTaskPass).toBe(false);
    expect(missingErrorsRes.telemetryErrors.length).toBeGreaterThan(0);
  });

  it('4. fails closed when longTasks.supported === false even with zero errors and gameplayCount === 0', () => {
    const res = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        longTasks: makeCleanLongTasks({ supported: false, gameplayCount: 0, gameplayMaxMs: 0 }),
      }),
      { gpu: false },
    );
    expect(res.ok).toBe(false);
    expect(res.p99Pass).toBe(false);
    expect(res.longTaskPass).toBe(false);
    expect(res.longTasksSupported).toBe(false);
    expect(
      res.telemetryErrors.some((msg) => msg.includes('LongTask observer unsupported or failed')),
    ).toBe(true);
  });

  it('5. fails closed when longTasks is missing, null, or contains non-finite/negative/inconsistent metrics', () => {
    const cases: ReadonlyArray<{ readonly label: string; readonly longTasks: BossCaptureTelemetryInput['longTasks'] }> = [
      { label: 'undefined longTasks', longTasks: undefined },
      { label: 'null longTasks', longTasks: null },
      { label: 'missing supported flag', longTasks: { gameplayCount: 0, gameplayMaxMs: 0 } },
      { label: 'missing gameplayCount & gameplayMaxMs', longTasks: { supported: true } },
      { label: 'NaN gameplayCount', longTasks: { supported: true, gameplayCount: Number.NaN, gameplayMaxMs: 0 } },
      { label: 'Infinity gameplayCount', longTasks: { supported: true, gameplayCount: Number.POSITIVE_INFINITY, gameplayMaxMs: 0 } },
      { label: 'negative gameplayCount', longTasks: { supported: true, gameplayCount: -1, gameplayMaxMs: 0 } },
      { label: 'fractional gameplayCount', longTasks: { supported: true, gameplayCount: 0.5, gameplayMaxMs: 0 } },
      { label: 'NaN gameplayMaxMs', longTasks: { supported: true, gameplayCount: 0, gameplayMaxMs: Number.NaN } },
      { label: 'Infinity gameplayMaxMs', longTasks: { supported: true, gameplayCount: 0, gameplayMaxMs: Number.POSITIVE_INFINITY } },
      { label: 'negative gameplayMaxMs', longTasks: { supported: true, gameplayCount: 0, gameplayMaxMs: -1 } },
      { label: 'inconsistent gameplayCount=0 with gameplayMaxMs>0', longTasks: { supported: true, gameplayCount: 0, gameplayMaxMs: 58.2 } },
    ];

    for (const tc of cases) {
      const res = evaluateBossCaptureTelemetryGate(
        makeCleanTelemetry({ longTasks: tc.longTasks }),
        { gpu: false },
      );
      expect(res.ok, `${tc.label}: ok must fail closed`).toBe(false);
      expect(res.p99Pass, `${tc.label}: p99Pass must fail closed`).toBe(false);
      expect(res.longTaskPass, `${tc.label}: longTaskPass must fail closed`).toBe(false);
      expect(res.telemetryErrors.length, `${tc.label}: diagnostic must be recorded`).toBeGreaterThan(0);
    }
  });

  it('6. fails closed when gameplayCount > 0 with clear diagnostic reporting count and maxMs', () => {
    const res = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        longTasks: makeCleanLongTasks({
          supported: true,
          gameplayCount: 2,
          gameplayMaxMs: 74.35,
          gameplayTotalMs: 132.8,
        }),
      }),
      { gpu: false },
    );
    expect(res.ok).toBe(false);
    expect(res.p99Pass).toBe(false);
    expect(res.longTaskPass).toBe(false);
    expect(res.longTasksSupported).toBe(true);
    expect(res.gameplayLongTasks).toBe(2);
    expect(res.gameplayLongTaskMaxMs).toBe(74.35);
    expect(
      res.telemetryErrors.some(
        (msg) => msg.includes('2 gameplay LongTask') && msg.includes('74.35ms'),
      ),
    ).toBe(true);
  });

  it('7. preserves consoleErrors / pageErrors separation and fails closed on framePacing / resumeTimeoutCount violations', () => {
    const consoleRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        errors: [{ source: 'console-error', message: 'console boom', timestampMs: 10 }],
      }),
      { gpu: false },
    );
    expect(consoleRes.ok).toBe(false);
    expect(consoleRes.p99Pass).toBe(true);
    expect(consoleRes.longTaskPass).toBe(true);
    expect(consoleRes.consoleErrors).toHaveLength(1);
    expect(consoleRes.pageErrors).toEqual([]);
    expect(consoleRes.probeErrors).toEqual([]);

    const pageRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        errors: [{ source: 'unhandledrejection', message: 'promise boom', timestampMs: 11 }],
      }),
      { gpu: false },
    );
    expect(pageRes.ok).toBe(false);
    expect(pageRes.p99Pass).toBe(true);
    expect(pageRes.longTaskPass).toBe(true);
    expect(pageRes.pageErrors).toHaveLength(1);

    const timeoutRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({ resumeTimeoutCount: 1 }),
      { gpu: false },
    );
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.p99Pass).toBe(false);
    expect(timeoutRes.resumeTimeoutCount).toBe(1);

    const nanTimeoutRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({ resumeTimeoutCount: Number.NaN }),
      { gpu: false },
    );
    expect(nanTimeoutRes.ok).toBe(false);
    expect(nanTimeoutRes.p99Pass).toBe(false);
    expect(nanTimeoutRes.resumeTimeoutCount).toBeNull();

    const missingHzRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        framePacing: {
          totalFrames: 120,
          p99Ms: 16.7,
          over50ms: 0,
          maxFrameMs: 17,
        },
      }),
      { gpu: false },
    );
    expect(missingHzRes.ok).toBe(false);
    expect(missingHzRes.p99Pass).toBe(false);

    const lowHzRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({
        framePacing: makeCleanFramePacing({ effectiveHz: 30 }),
      }),
      { gpu: false },
    );
    expect(lowHzRes.ok).toBe(false);
    expect(lowHzRes.p99Pass).toBe(false);

    const nullFpRes = evaluateBossCaptureTelemetryGate(
      makeCleanTelemetry({ framePacing: null }),
      { gpu: false },
    );
    expect(nullFpRes.ok).toBe(false);
    expect(nullFpRes.p99Pass).toBe(false);
  });

  it('8. end-to-end with PASSIVE_PROBE_SCRIPT: missing or throwing PerformanceObserver fails closed while working observer passes', () => {
    const supportedTelemetry = runPassiveProbeInSandbox('supported');
    const supportedGate = evaluateBossCaptureTelemetryGate(supportedTelemetry, { gpu: false });
    expect(supportedGate.ok).toBe(true);
    expect(supportedGate.p99Pass).toBe(true);
    expect(supportedGate.longTaskPass).toBe(true);
    expect(supportedGate.longTasksSupported).toBe(true);
    expect(supportedGate.probeErrors).toEqual([]);

    const missingTelemetry = runPassiveProbeInSandbox('missing');
    const missingGate = evaluateBossCaptureTelemetryGate(missingTelemetry, { gpu: false });
    expect(missingGate.ok).toBe(false);
    expect(missingGate.p99Pass).toBe(false);
    expect(missingGate.longTaskPass).toBe(false);
    expect(missingGate.longTasksSupported).toBe(false);
    expect(missingGate.probeErrors.length).toBeGreaterThanOrEqual(1);
    expect(
      missingGate.probeErrors.some(
        (e) => e.source === 'probe-error' && e.message.includes('PerformanceObserver'),
      ),
    ).toBe(true);

    const throwingTelemetry = runPassiveProbeInSandbox('throws');
    const throwingGate = evaluateBossCaptureTelemetryGate(throwingTelemetry, { gpu: false });
    expect(throwingGate.ok).toBe(false);
    expect(throwingGate.p99Pass).toBe(false);
    expect(throwingGate.longTaskPass).toBe(false);
    expect(throwingGate.longTasksSupported).toBe(false);
    expect(throwingGate.probeErrors.length).toBeGreaterThanOrEqual(1);
    expect(
      throwingGate.probeErrors.some(
        (e) => e.source === 'probe-error' && e.message.includes('longtask'),
      ),
    ).toBe(true);
  });

  it('9. boss-capture.ts main() wires evaluateBossCaptureTelemetryGate, surfaces probeErrors/telemetryErrors, and removes fail-open ?? 0 fallback', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'tools/playtest/boss-capture.ts'),
      'utf8',
    );
    expect(src).toContain('export function evaluateBossCaptureTelemetryGate(');
    expect(src).toContain('evaluateBossCaptureTelemetryGate(telemetry,');
    expect(src).toContain('telemetryGate.ok');
    expect(src).toContain("source === 'probe-error'");
    expect(src).toContain('longTasksSupported');
    expect(src).toContain('probeErrors');
    expect(src).toContain('telemetryErrors');
    expect(src).not.toContain('telemetry.longTasks?.gameplayCount ?? 0');
  });
});
