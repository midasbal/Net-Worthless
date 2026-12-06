// Runs once when the server starts (Next.js instrumentation hook). A missing or malformed key stops the process,
// naming the variable and never a value, instead of leaving a server that answers every request with a 500.
export async function register(): Promise<void> {
  if (process.env['NEXT_RUNTIME'] === 'nodejs') {
    const { assertServerEnvAtStartup } = await import('@server/startup');
    assertServerEnvAtStartup();
  }
}
