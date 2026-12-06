import { serverRoutes } from '@server/api/server-routes';

export const dynamic = 'force-dynamic';

// Every method is routed to the one handler, which answers a method the route does not take with a typed 405 (Next would answer
// with an empty body).
const handle = (request: Request): Promise<Response> => serverRoutes().tokenPools(request);
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
