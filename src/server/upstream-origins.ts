// Where the two keyed upstreams live. Server only: the browser has no business knowing these hosts (it calls our own routes), and
// check:bundle refuses either name in a client file, so they cannot sit in a constant that client code imports.
import 'server-only';

export const HELIUS_ORIGIN = 'https://mainnet.helius-rpc.com';
export const COINGECKO_API = { origin: 'https://pro-api.coingecko.com', basePath: '/api/v3' } as const;
