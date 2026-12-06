// Injected I/O (roadmap R0.2). Every function that reaches the network or reads the time takes these as
// parameters, so tests replay recorded responses and fix the time. Types only: no implementation lives in core.

/** The subset of `fetch` the app uses. Production passes the global `fetch`; tests pass a replay of a recorded fixture. */
export type Fetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** The only source of "now" (epoch milliseconds). Production passes `{ now: () => Date.now() }`. */
export interface Clock {
  now(): number;
}

/** What an I/O function receives. */
export interface Io {
  readonly fetch: Fetch;
  readonly clock: Clock;
}
