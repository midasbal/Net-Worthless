// CoinGecko key usage (roadmap R6.2): reading the answer of GET /api/v3/key and judging it against the monthly quota. Pure; no network.
// Warnings at 50 % and 80 % of the monthly quota (THREAT_MODEL GAP-8). Whole numbers only: the percentage is integer arithmetic.
export const WARN_AT_PERCENT = [50, 80];

const whole = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * The account's monthly usage from the answer, or null if the answer is not what the endpoint documents (never guess a figure).
 * `used + remaining` must equal the credit: an answer that does not add up is not believed.
 */
export function parseKeyUsage(body) {
  if (typeof body !== 'object' || body === null) return null;
  const { plan, rate_limit_request_per_minute: perMinute, monthly_call_credit: credit, current_total_monthly_calls: used, current_remaining_monthly_calls: remaining } = body;
  if (typeof plan !== 'string' || !whole(perMinute) || !whole(credit) || !whole(used) || !whole(remaining) || credit === 0 || used + remaining !== credit) return null;
  const keyUsed = body.api_key_current_total_monthly_calls;
  return { plan, perMinute, credit, used, remaining, keyUsed: whole(keyUsed) ? keyUsed : null };
}

/** Tenths of a percent, rounded down: 1,128 of 500,000 is 2 (0.2 %). */
export const permille = ({ used, credit }) => Number((BigInt(used) * 1000n) / BigInt(credit));

/** The highest threshold reached, or null: 500 or more tenths is 50 %, 800 or more is 80 %. */
export function levelOf(usage) {
  const tenths = permille(usage);
  return [...WARN_AT_PERCENT].reverse().find((percent) => tenths >= percent * 10) ?? null;
}

const n = (value) => value.toLocaleString('en-US');

/** The lines to print, and the exit code: 0 below 50 %, 1 from 50 %, 2 from 80 %. */
export function report(usage) {
  const tenths = permille(usage);
  const level = levelOf(usage);
  const lines = [
    `CoinGecko plan "${usage.plan}": ${n(usage.perMinute)} requests a minute, ${n(usage.credit)} calls a month.`,
    `Used ${n(usage.used)} of ${n(usage.credit)} this month (${Math.floor(tenths / 10)}.${tenths % 10} %); ${n(usage.remaining)} left.`,
  ];
  if (usage.keyUsed !== null && usage.keyUsed !== usage.used) lines.push(`Of that, this key made ${n(usage.keyUsed)}; the rest is the account's other keys.`);
  if (level === null) lines.push(`Below ${WARN_AT_PERCENT[0]} %: nothing to do.`);
  else lines.push(`WARNING: ${level} % of the monthly quota is used (thresholds ${WARN_AT_PERCENT.join(' % and ')} %).`);
  return { lines, code: level === null ? 0 : level === WARN_AT_PERCENT[0] ? 1 : 2 };
}
