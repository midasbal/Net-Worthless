import { serverRoutes } from '@server/api/server-routes';

export const dynamic = 'force-dynamic';
// A ceiling well above the slowest legitimate route (the sale build makes three upstream calls) and far below the plan's 300 s.
export const maxDuration = 60;

// Every method is routed to the one handler, which answers a method the route does not take with a typed 405 (Next would answer
// with an empty body).
const handle = (request: Request): Promise<Response> => serverRoutes().tokenPools(request);
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
