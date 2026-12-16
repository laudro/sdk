import {
  BookingRequestCreate,
  CACHE_TAGS,
  ContactCreate,
  EventRequestCreate,
  GuestBookingChange,
  LEGACY_PREVIEW_TOKEN_HEADER,
  Problem,
  ReservationCreate,
  ReservationError,
  TrackEvent,
  type BookingResponse,
  type BookingTimes,
  type BookingTimesQuery,
  type EventPackagesResponse,
  type GuestBookingView,
  type HoursResponse,
  type LangQuery,
  type LocationsResponse,
  type LunchDayResponse,
  type LunchQuery,
  type LunchWeekResponse,
  type MenusQuery,
  type MenusResponse,
  type Page,
  type PreviewCheck,
  type RequestCreated,
  type ReservationAvailability,
  type ReservationAvailabilityQuery,
  type ReservationCreated,
  type ReservationErrorCode,
  type ReservationTime,
  type Site,
  type HoursQuery,
} from "@laudrohq/contracts";
import { z } from "zod";
import {
  isRetryableIdempotentWrite,
  isRetryableRead,
  isRetryableWrite,
  parseRetryAfter,
  withRetry,
  type RetryOptions,
} from "./retry";

export interface LaudroClientOptions {
  /** Base URL including /v1, e.g. https://api.laudro.app/v1 */
  apiUrl: string;
  /** Site secret (lds_live_...). Server env only, never in the browser. */
  secret: string;
  /** Override fetch (tests). Defaults to global fetch. */
  fetch?: typeof fetch;
  /**
   * Retries for 429 and 5xx, and network errors. Reads and idempotent writes (form
   * requests, which always carry an Idempotency-Key) retry all; `track` retries 429 only.
   */
  retry?: RetryOptions;
  /** Fallback revalidate in seconds for reads. Default one hour. */
  revalidate?: number | false;
  /**
   * Framework hook for cacheable GETs (non-preview, with tags). Returns extra fetch init,
   * e.g. Next.js `{ next: { tags, revalidate } }`. Default: plain fetch, no cache hints.
   * `path` can hold a guest booking token (a credential): a hook must never log it.
   */
  readInit?: (ctx: {
    path: string;
    tags: string[];
    revalidate: number | false;
  }) => Partial<RequestInit> | undefined;
}

function problemMessage(status: number, problem: Problem | null): string {
  let msg = problem?.title ?? `Restaurant API error ${status}`;
  if (problem?.detail && problem.detail !== problem.title) msg += `: ${problem.detail}`;
  const fields = (problem?.errors ?? []).map((e) => `${e.path}: ${e.message}`);
  if (fields.length > 0) msg += `: ${fields.join("; ")}`;
  return msg;
}

export class LaudroApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: Problem | null,
    /** Seconds from the `Retry-After` header, when the API sent one (a 429 does). */
    readonly retryAfter?: number,
    /** The parsed JSON body of the error response, as sent (it can hold fields `problem` drops). */
    readonly body?: unknown,
  ) {
    super(problemMessage(status, problem));
    this.name = "LaudroApiError";
  }

  /** Field errors of a 422, keyed by field path. */
  get fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const e of this.problem?.errors ?? []) out[e.path] ??= e.message;
    return out;
  }
}

/**
 * A definite refusal of `reservations.create`: nothing was booked. `code` is one of
 * `slot_taken` (409, see `alternatives`), `idempotency_mismatch` (409, the key was used with
 * another body), `instant_unavailable` (503) and `too_large` (422). For the last two, fall back
 * to `bookingRequests.create` or the phone.
 */
export class LaudroReservationError extends LaudroApiError {
  constructor(
    status: number,
    problem: Problem | null,
    readonly code: ReservationErrorCode,
    /** Up to 3 nearby free times; filled for `slot_taken`, empty otherwise. */
    readonly alternatives: ReservationTime[],
    retryAfter?: number,
    body?: unknown,
  ) {
    super(status, problem, retryAfter, body);
    this.name = "LaudroReservationError";
  }
}

/**
 * The outcome of `reservations.create` is unknown: the network failed, or the API answered 5xx,
 * after the SDK's own retries. The booking may or may not exist. Call `create` again with the
 * same `idempotencyKey` and the same body: if the booking was made, the API returns that same
 * booking and does not book twice. Do not tell the guest it worked or failed before then.
 */
export class LaudroReservationOutcomeUnknownError extends Error {
  constructor(
    /** The key to replay with. */
    readonly idempotencyKey: string,
    /** HTTP status of the last answer, or undefined after a network error. */
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(
      `Reservation outcome unknown${status ? ` (HTTP ${status})` : ""}: replay with the same idempotency key and body`,
      options,
    );
    this.name = "LaudroReservationOutcomeUnknownError";
  }
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  method?: "GET" | "POST";
  /** Cache tags (laudro:menus, ...). Handed to `readInit`; Next.js turns them into `next.tags`. */
  tags?: string[];
  revalidate?: number | false;
  headers?: Record<string, string>;
  /** The call carries an Idempotency-Key, so network errors and 5xx are safe to retry. */
  idempotent?: boolean;
  /** Called with the response headers of a successful call. */
  onResponse?: (headers: Headers) => void;
}

/** Options for the form and track calls. */
export interface WriteOptions {
  /**
   * The visitor's IP, from the site route's request. Rate limits count per IP, so pass it;
   * without it every visitor of the site shares one bucket.
   */
  ip?: string;
  /**
   * Idempotency-Key header for form requests. Default: a random UUID per call, reused on
   * every retry of that call. Pass your own to dedupe across calls.
   */
  idempotencyKey?: string;
  /**
   * Called with the response headers of a successful form call. Site-kit reads the
   * `laudro-debug` header of a demo site here. Server side only.
   */
  onResponse?: (headers: Headers) => void;
}

/** Default fallback revalidate (seconds). A missed webhook heals within one hour. */
export const DEFAULT_REVALIDATE_SECONDS = 3600;

export function createClient(options: LaudroClientOptions) {
  return build(options, null);
}

function build(options: LaudroClientOptions, previewToken: string | null) {
  if (!options.apiUrl) throw new Error("createClient: apiUrl is required");
  if (!options.secret) throw new Error("createClient: secret is required");
  const base = options.apiUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const fallbackRevalidate = options.revalidate ?? DEFAULT_REVALIDATE_SECONDS;

  async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const url = new URL(base + (path.startsWith("/") ? path : `/${path}`));
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const method = opts.method ?? (opts.body === undefined ? "GET" : "POST");
    const headers: Record<string, string> = {
      authorization: `Bearer ${options.secret}`,
      accept: "application/json",
      ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
      ...opts.headers,
    };
    const init: RequestInit = {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    };
    if (method === "GET" && previewToken) {
      // Draft Mode: never cache drafts.
      url.searchParams.set("preview", "1");
      // Legacy header on purpose: a pre-rename API only reads it (the new API accepts both).
      // Switch to PREVIEW_TOKEN_HEADER (`laudro-preview-token`) in a later release.
      headers[LEGACY_PREVIEW_TOKEN_HEADER] = previewToken;
      init.cache = "no-store";
    } else if (method === "GET" && (opts.tags || opts.revalidate !== undefined)) {
      Object.assign(
        init,
        options.readInit?.({
          path,
          tags: opts.tags ?? [],
          revalidate: opts.revalidate ?? fallbackRevalidate,
        }),
      );
      // A read that must never be cached (a guest booking): also tell fetch itself.
      if (opts.revalidate === 0) init.cache = "no-store";
    } else if (method !== "GET") {
      init.cache = "no-store";
    }
    const res = await withRetry(() => doFetch(url, init), {
      ...options.retry,
      retryable:
        method === "GET"
          ? isRetryableRead
          : opts.idempotent
            ? isRetryableIdempotentWrite
            : isRetryableWrite,
      retryNetwork: method === "GET" || opts.idempotent === true,
    });
    if (res.status === 204) return undefined as T;
    if (res.ok) opts.onResponse?.(res.headers);
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const parsed = Problem.safeParse(json);
      const wait = parseRetryAfter(res.headers.get("retry-after"));
      throw new LaudroApiError(
        res.status,
        parsed.success ? parsed.data : null,
        wait === null ? undefined : Math.ceil(wait / 1000),
        json,
      );
    }
    return json as T;
  }

  const read = <T>(path: string, tags: string[], query?: object) =>
    request<T>(path, { query: query as RequestOptions["query"], tags });

  function write<S extends z.ZodType, R = RequestCreated>(
    path: string,
    schema: S,
    body: z.input<S>,
    o?: WriteOptions,
  ) {
    // Check on our side first, so a typo fails fast with the same field paths as the API.
    const parsed = schema.parse(body);
    // The key is picked once here, so every retry of this call sends the same one.
    return request<R>(path, {
      method: "POST",
      body: parsed,
      idempotent: true,
      ...(o?.onResponse ? { onResponse: o.onResponse } : {}),
      headers: {
        "idempotency-key": o?.idempotencyKey ?? crypto.randomUUID(),
        ...(o?.ip ? { "x-forwarded-for": o.ip } : {}),
      },
    });
  }

  function createReservation(
    body: ReservationCreate,
    o: WriteOptions & { idempotencyKey: string },
  ): Promise<ReservationCreated> {
    const key = z.string().min(1, "idempotencyKey is required").parse(o.idempotencyKey);
    return write<typeof ReservationCreate, ReservationCreated>(
      "/reservations",
      ReservationCreate,
      body,
      { ...o, idempotencyKey: key },
    ).catch((err: unknown) => {
      if (err instanceof LaudroApiError) {
        const coded = ReservationError.safeParse(err.body);
        if (coded.success) {
          const c = coded.data;
          throw new LaudroReservationError(
            err.status,
            err.problem,
            c.code,
            c.code === "slot_taken" ? c.alternatives : [],
            err.retryAfter,
            err.body,
          );
        }
        if (err.status >= 500) {
          throw new LaudroReservationOutcomeUnknownError(key, err.status, { cause: err });
        }
        throw err;
      }
      // fetch failed on every attempt: the API may have stored the booking.
      throw new LaudroReservationOutcomeUnknownError(key, undefined, { cause: err });
    });
  }

  function lunch(q: LunchQuery & { week: string }): Promise<LunchWeekResponse>;
  function lunch(q?: LunchQuery & { week?: undefined }): Promise<LunchDayResponse>;
  function lunch(q: LunchQuery = {}): Promise<LunchDayResponse | LunchWeekResponse> {
    return read("/lunch", [CACHE_TAGS.lunch], q);
  }

  return {
    request,
    /** Restaurant name, logo, brand, social links, languages, booking mode, contact. */
    site: (q: LangQuery = {}) => read<Site>("/site", [CACHE_TAGS.site], q),
    locations: (q: LangQuery = {}) => read<LocationsResponse>("/locations", [CACHE_TAGS.site], q),
    /** Resolved hours per date, max 62 days. */
    hours: (q: HoursQuery) => read<HoursResponse>("/hours", [CACHE_TAGS.hours], q),
    menus: (q: MenusQuery = {}) => read<MenusResponse>("/menus", [CACHE_TAGS.menus], q),
    /** `{ week }` returns each day of the ISO week; otherwise one day (default today). */
    lunch,
    page: (key: string, q: LangQuery = {}) =>
      read<Page>(`/pages/${encodeURIComponent(key)}`, [CACHE_TAGS.page(key), CACHE_TAGS.pages], q),
    packages: (q: LangQuery = {}) =>
      read<EventPackagesResponse>("/events/packages", [CACHE_TAGS.packages], q),
    booking: Object.assign(
      (q: LangQuery = {}) => read<BookingResponse>("/booking", [CACHE_TAGS.booking], q),
      {
        /** Start times a booking request is accepted for on one date. */
        times: (q: BookingTimesQuery) =>
          read<BookingTimes>("/booking/times", [CACHE_TAGS.booking, CACHE_TAGS.hours], q),
      },
    ),
    /** Check a preview token (from `/api/laudro-preview?token=`) before turning on Draft Mode. */
    checkPreview: (token: string) =>
      request<PreviewCheck>("/preview", { query: { token }, revalidate: 0 }),
    bookingRequests: {
      create: (body: BookingRequestCreate, o?: WriteOptions) =>
        write("/booking-requests", BookingRequestCreate, body, o),
    },
    /**
     * Instant reservations: a booking confirmed at once, for locations whose `site().reservations`
     * (or `booking().locations[].reservations`) says `instant: true`. Otherwise use
     * `bookingRequests.create`.
     */
    reservations: {
      /** Free start times for a date and party size. Advice only (`create` checks again). Never cached. */
      availability: (q: ReservationAvailabilityQuery) =>
        request<ReservationAvailability>("/reservations/availability", {
          query: q as RequestOptions["query"],
          revalidate: 0,
        }),
      /**
       * Book a table. The caller picks `idempotencyKey` (a stable id for this guest attempt,
       * for example one UUID per form) and sends the same key on every replay. The SDK reuses
       * it on its own network and 5xx retries. Replaying the same key and body returns the same
       * booking; the same key with another body is `idempotency_mismatch`.
       *
       * Resolves with the `ReservationCreated` (201). Throws `LaudroReservationError` for a
       * definite refusal (`code`, and `alternatives` on `slot_taken`), and
       * `LaudroReservationOutcomeUnknownError` when the result is unknown: replay with the same
       * key and body.
       */
      create: createReservation,
    },
    /**
     * The guest manage link: the booking of the token from the link in the guest message.
     * Never cached. An unknown, expired or revoked token is a 404 (`LaudroApiError`). Pass
     * `ip` (the visitor's) on the writes: they share the booking rate limit.
     */
    guestBooking: (token: string) =>
      request<GuestBookingView>(`/guest/bookings/${encodeURIComponent(token)}`, { revalidate: 0 }),
    cancelGuestBooking: (token: string, o?: Pick<WriteOptions, "ip">) =>
      request<GuestBookingView>(`/guest/bookings/${encodeURIComponent(token)}/cancel`, {
        method: "POST",
        headers: o?.ip ? { "x-forwarded-for": o.ip } : undefined,
      }),
    changeGuestBooking: (token: string, change: GuestBookingChange, o?: Pick<WriteOptions, "ip">) =>
      request<GuestBookingView>(`/guest/bookings/${encodeURIComponent(token)}/change`, {
        method: "POST",
        body: GuestBookingChange.parse(change),
        headers: o?.ip ? { "x-forwarded-for": o.ip } : undefined,
      }),
    eventRequests: {
      create: (body: EventRequestCreate, o?: WriteOptions) =>
        write("/event-requests", EventRequestCreate, body, o),
    },
    contact: {
      create: (body: ContactCreate, o?: WriteOptions) => write("/contact", ContactCreate, body, o),
    },
    /** Daily counter. Returns nothing (204). Never throws: analytics must not break a page. */
    track: async (event: TrackEvent, o?: WriteOptions): Promise<void> => {
      const parsed = TrackEvent.safeParse(event);
      if (!parsed.success) return;
      try {
        await request<void>("/track", {
          method: "POST",
          body: parsed.data,
          headers: o?.ip ? { "x-forwarded-for": o.ip } : undefined,
        });
      } catch {
        // ignore
      }
    },
    /**
     * A client for Draft Mode: reads send `?preview=1` with the token and skip the cache, so
     * drafts never land in the shared Next.js cache.
     */
    withPreview: (token: string) => build(options, token),
  };
}

export type LaudroClient = ReturnType<typeof createClient>;

/** @deprecated Use LaudroApiError. */
export const RbApiError = LaudroApiError;
/** @deprecated Use LaudroApiError. */
export type RbApiError = LaudroApiError;
/** @deprecated Use LaudroClient. */
export type RbClient = LaudroClient;
/** @deprecated Use LaudroClientOptions. */
export type RbClientOptions = LaudroClientOptions;
