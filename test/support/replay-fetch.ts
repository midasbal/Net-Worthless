import type { Fetch } from '@core/io';

import type { Fixture } from './fixtures';

/** A `Fetch` that answers every call with one recorded (or hostile) fixture. This is how tests exercise upstream clients. */
export function replayFetch(fixture: Fixture): Fetch {
  return () => {
    const { status, headers, body, bodyText } = fixture.response;
    return Promise.resolve(new Response(bodyText ?? JSON.stringify(body), { status, headers: { ...headers } }));
  };
}
