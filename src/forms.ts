/**
 * Browser-safe form helpers: `@laudrohq/sdk/forms`.
 *
 * The browser never talks to the API and never sees the site secret. A form posts to the
 * site's own route (for example `/api/booking`), and that route calls the server client
 * (`rb.bookingRequests.create`). This entry gives the browser the same zod schemas for
 * client-side checks and a small `submitForm` with the same retry rules.
 */
import { Problem, RequestCreated } from "@laudrohq/contracts";
import { isRetryableWrite, withRetry, type RetryOptions } from "./retry";

export {
  BookingRequestCreate,
  ContactCreate,
  EventRequestCreate,
  Problem,
  RequestCreated,
  ReservationAvailability,
  ReservationAvailabilityQuery,
  ReservationCreate,
  ReservationCreated,
  ReservationError,
  ReservationErrorCode,
  ReservationTime,
  TrackEvent,
} from "@laudrohq/contracts";
export type { ProblemFieldError } from "@laudrohq/contracts";

export type SubmitResult =
  | { ok: true; data: RequestCreated }
  | { ok: false; status: number; problem: Problem | null; fieldErrors: Record<string, string> };

/** Field path to the first message, from a problem+json body. */
export function fieldErrors(problem: Problem | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of problem?.errors ?? []) out[e.path] ??= e.message;
  return out;
}

/**
 * POST JSON to the site's own form route. Retries a 429 with backoff (honours Retry-After);
 * never retries 5xx, so a booking is not sent twice. Network errors resolve as status 0.
 */
export async function submitForm(
  url: string,
  body: unknown,
  opts: { fetch?: typeof fetch; retry?: RetryOptions; headers?: Record<string, string> } = {},
): Promise<SubmitResult> {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await withRetry(
      () =>
        doFetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            ...opts.headers,
          },
          body: JSON.stringify(body),
        }),
      { ...opts.retry, retryable: isRetryableWrite, retryNetwork: false },
    );
  } catch {
    return { ok: false, status: 0, problem: null, fieldErrors: {} };
  }
  let json: unknown;
  try {
    const text = await res.text();
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.ok) {
    const data = RequestCreated.safeParse(json);
    if (data.success) return { ok: true, data: data.data };
    return { ok: false, status: res.status, problem: null, fieldErrors: {} };
  }
  const parsed = Problem.safeParse(json);
  const problem = parsed.success ? parsed.data : null;
  return { ok: false, status: res.status, problem, fieldErrors: fieldErrors(problem) };
}
