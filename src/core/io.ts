// Injected I/O (roadmap R0.2). Every function that reaches the network or reads the time takes these as
// parameters, so tests replay recorded responses and fix the time. Types only: no implementation lives in core.

/** The subset of `fetch` the app uses. Production passes the global `fetch`; tests pass a replay of a recorded fixture. */
export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** The only source of "now" (epoch milliseconds). Production passes `{ now: () => Date.now() }`. */
export interface Clock {
  now(): number;
}

/** Waits. Production passes a `setTimeout` wrapper; tests pass a recorder that advances a fixed clock. */
export type Sleep = (ms: number) => Promise<void>;

/** A random number in [0, 1), for jitter. Production passes `Math.random`; tests pass a fixed sequence. */
export type Random = () => number;

/**
 * A log line. The fixed vocabulary is the point: no address, no URL, no key and no response text can be put in one
 * (rule X3). Clients call it with the upstream's name, an event word and numbers only.
 */
export interface LogLine {
  readonly upstream: string;
  readonly event: 'attempt' | 'retry' | 'error' | 'breaker_open' | 'breaker_closed' | 'probe';
  readonly code?: string;
  readonly status?: number;
  readonly attempt?: number;
  readonly waitMs?: number;
}
export type Log = (line: LogLine) => void;

/** What an I/O function receives. */
export interface Io {
  readonly fetch: Fetch;
  readonly clock: Clock;
}

/** What an upstream client receives: the I/O above plus waiting, jitter and logging. */
export interface UpstreamIo extends Io {
  readonly sleep: Sleep;
  readonly random: Random;
  readonly log: Log;
}
