// Redaction (rule X3). The Helius key travels in a URL query string, so nothing derived from a URL, an error or a response
// body is ever shown without passing through here; the clients also never copy an upstream's text into an error.
import 'server-only';

const KEY_IN_URL = /([?&]|\b)(api-key|api_key|apikey)=[^&\s"'<>]*/gi;
const URL_LIKE = /https?:\/\/[^\s"'<>]+/gi;

/** Removes every secret value, any `api-key=...` pair and any URL from the text. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length > 0) out = out.split(secret).join('[redacted]');
  return out.replace(KEY_IN_URL, '$1$2=[redacted]').replace(URL_LIKE, '[url]');
}
