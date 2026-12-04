/** Retry policy for 429 and 5xx. Shared by the server client and the browser form helper. */
export interface RetryOptions {
  /** Extra attempts after the first one. Default 2. 0 turns retries off. */
  retries?: number;
  /** First backoff in ms; doubles each attempt, with jitter. Default 250. */
  baseDelayMs?: number;
  /**
   * Upper bound for one wait. A Retry-After longer than this is not waited for: the response
   * is returned at once, so a rate limit that lasts a minute fails fast. Default 5000.
   */
  maxDelayMs?: number;
  /** Override the wait (tests). */
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_RETRIES = 2;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Seconds or an HTTP date. Returns ms, or null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export function backoffMs(
  attempt: number,
  base: number,
  max: number,
  random = Math.random,
): number {
  const exp = base * 2 ** attempt;
  return Math.min(max, Math.round(exp / 2 + random() * (exp / 2)));
}

/**
 * Calls `send` until it returns a response that is not retryable, or attempts run out.
 * `retryable(status)` decides per call: reads retry 429 and 5xx, writes only 429 (the API
 * rejected the request before it stored anything). Network errors retry only when
 * `retryNetwork` is true. When the response has a Retry-After longer than `maxDelayMs`, it is
 * returned at once, without a retry.
 */
export async function withRetry(
  send: () => Promise<Response>,
  opts: RetryOptions & {
    retryable: (status: number, res: Response) => boolean;
    retryNetwork: boolean;
  },
): Promise<Response> {
  const retries = Math.max(0, opts.retries ?? DEFAULT_RETRIES);
  const base = opts.baseDelayMs ?? 250;
  const max = opts.maxDelayMs ?? 5000;
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await send();
    } catch (err) {
      if (!opts.retryNetwork || attempt >= retries) throw err;
      await sleep(backoffMs(attempt, base, max));
      continue;
    }
    if (attempt >= retries || !opts.retryable(res.status, res)) return res;
    const after = parseRetryAfter(res.headers.get("retry-after"));
    if (after !== null && after > max) return res;
    // Release the body so the connection can be reused. Not awaited: a tee'd stream only
    // settles its cancel when every branch is cancelled.
    res.body?.cancel().catch(() => undefined);
    await sleep(after ?? backoffMs(attempt, base, max));
  }
}

export const isRetryableRead = (status: number) => status === 429 || status >= 500;
export const isRetryableWrite = (status: number) => status === 429;
/** Idempotent writes also retry 409 "in progress", which the API sends with Retry-After. */
export const isRetryableIdempotentWrite = (status: number, res: Response) =>
  isRetryableRead(status) || (status === 409 && res.headers.has("retry-after"));
