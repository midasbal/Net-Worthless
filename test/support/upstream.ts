// Test doubles for the upstream clients: a scripted `fetch` fed with recorded (or hostile) fixtures, a clock that only moves
// when the client sleeps, a fixed random source and a log collector. The product has none of this.
import type { LogLine, UpstreamIo } from '@core/io';

import { loadFixture, type Fixture, type Upstream } from './fixtures';

export type Step = Fixture | Error | { status: number; headers?: Record<string, string>; body?: unknown; bodyText?: string };

export interface RecordedCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

export const fixtureStep = (upstream: Upstream, name: string): Fixture => loadFixture(upstream, name);

function toResponse(step: Exclude<Step, Error>): Response {
  const response = 'response' in step ? step.response : step;
  const text = response.bodyText ?? JSON.stringify(response.body ?? null);
  return new Response(text, { status: response.status, headers: { ...(response.headers ?? {}) } });
}

/** Answers the steps in order (the last one repeats); an Error step makes fetch fail with that error. */
export function scriptedFetch(steps: readonly Step[]) {
  const calls: RecordedCall[] = [];
  const fetchDouble = (input: string | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    calls.push({ url: String(input), method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : undefined });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step === undefined) return Promise.reject(new Error('no step'));
    return step instanceof Error ? Promise.reject(step) : Promise.resolve(toResponse(step));
  };
  return { fetch: fetchDouble, calls };
}

export const START = 1_796_000_000_000;

/** Answers each request from a function of the request, so a test can switch an upstream "down" and "up". */
export function routedFetch(route: (call: RecordedCall, index: number) => Step) {
  const calls: RecordedCall[] = [];
  const fetchDouble = (input: string | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const call: RecordedCall = { url: String(input), method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : undefined };
    calls.push(call);
    const step = route(call, calls.length - 1);
    return step instanceof Error ? Promise.reject(step) : Promise.resolve(toResponse(step));
  };
  return { fetch: fetchDouble, calls };
}

export function testIo(steps: readonly Step[] | ((call: RecordedCall, index: number) => Step), options: { random?: number } = {}) {
  const script = typeof steps === 'function' ? routedFetch(steps) : scriptedFetch(steps);
  const state = { now: START };
  const sleeps: number[] = [];
  const logs: LogLine[] = [];
  const io: UpstreamIo = {
    fetch: script.fetch,
    clock: { now: () => state.now },
    sleep: (ms) => {
      sleeps.push(ms);
      state.now += ms;
      return Promise.resolve();
    },
    random: () => options.random ?? 0.5, // 0.5 means no jitter
    log: (line) => logs.push(line),
  };
  return { io, calls: script.calls, sleeps, logs, advance: (ms: number) => (state.now += ms), clock: state };
}

export const timeoutError = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
