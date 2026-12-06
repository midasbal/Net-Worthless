// Server layer: route handlers, upstream clients, caching, validation, redaction.
// Every file in this directory imports "server-only" so a client bundle that reaches it fails the build.
import 'server-only';

export {};
