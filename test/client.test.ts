import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createClient,
  LaudroReservationError,
  LaudroReservationOutcomeUnknownError,
  openNow,
  parseRetryAfter,
  RbApiError,
  signFormToken,
} from "../src";
import { fieldErrors, submitForm } from "../src/forms";

interface Call {
  url: URL;
  init: RequestInit & { next?: { tags?: string[]; revalidate?: number | false } };
}

/** A mock fetch that answers from a queue and records each call. */
function mockFetch(...responses: (Response | (() => Response) | Error)[]) {
  const calls: Call[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: new URL(String(input), "https://site.test"),
      init: (init ?? {}) as Call["init"],
    });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    if (!next) throw new Error("no response queued");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next.clone();
  };
  return { fetch: fn as typeof fetch, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const problem = (status: number, extra: object = {}) =>
  json({ type: "about:blank", title: "Error", status, code: "validation", ...extra }, status, {
    "content-type": "application/problem+json",
  });

const sleeps: number[] = [];
const retry = { sleep: async (ms: number) => void sleeps.push(ms) };

function client(f: typeof fetch) {
  return createClient({ apiUrl: "https://api.test/v1/", secret: "rbs_test", fetch: f, retry });
}

const BOOKING = {
  date: "2026-12-01",
  time: "19:00",
  party_size: 2,
  name: "Test Guest",
  phone: "+372 5555 0000",
  t: "1700000000.abc",
};

describe("reads", () => {
  it("builds the URL, query and cache tags", async () => {
    const m = mockFetch(json({ ok: true }));
    const rb = client(m.fetch);
    await rb.menus({ lang: "en", kind: "main" });
    await rb.page("about", { lang: "en" });
    await rb.hours({ from: "2026-12-01", to: "2026-12-07" });
    await rb.lunch({ week: "2026-W49" });
    const [menus, page, hours, lunch] = m.calls;
    expect(menus?.url.pathname).toBe("/v1/menus");
    expect(menus?.url.searchParams.get("lang")).toBe("en");
    expect(menus?.url.searchParams.get("kind")).toBe("main");
    expect(menus?.init.next).toEqual({ tags: ["laudro:menus"], revalidate: 3600 });
    expect(new Headers(menus?.init.headers).get("authorization")).toBe("Bearer rbs_test");
    expect(page?.url.pathname).toBe("/v1/pages/about");
    expect(page?.init.next?.tags).toEqual(["laudro:pages:about", "laudro:pages"]);
    expect(hours?.url.search).toBe("?from=2026-12-01&to=2026-12-07");
    expect(lunch?.url.searchParams.get("week")).toBe("2026-W49");
    expect(lunch?.init.method).toBe("GET");
  });

  it("withPreview sends ?preview=1 and the token header, and skips the cache", async () => {
    const m = mockFetch(json({ ok: true }));
    const rb = client(m.fetch).withPreview("ldp1.tok");
    await rb.lunch();
    const c = m.calls[0];
    expect(c?.url.searchParams.get("preview")).toBe("1");
    expect(new Headers(c?.init.headers).get("rb-preview-token")).toBe("ldp1.tok");
    expect(c?.init.cache).toBe("no-store");
    expect(c?.init.next).toBeUndefined();
  });

  it("throws RbApiError with the problem and field errors", async () => {
    const m = mockFetch(
      problem(422, { errors: [{ path: "date", code: "past", message: "Date is past" }] }),
    );
    const err = await client(m.fetch)
      .site()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RbApiError);
    expect((err as RbApiError).status).toBe(422);
    expect((err as RbApiError).fieldErrors).toEqual({ date: "Date is past" });
  });
});

describe("retries", () => {
  it("reads booking times with the query and cache tags", async () => {
    const body = { date: "2026-12-01", times: ["19:00"] };
    const m = mockFetch(json(body));
    const rb = client(m.fetch);
    await expect(
      rb.booking.times({
        date: "2026-12-01",
        location_id: "a2000000-0000-4000-8000-000000000001",
        party_size: 4,
        lang: "en",
      }),
    ).resolves.toEqual(body);
    const c = m.calls[0];
    expect(c?.url.pathname).toBe("/v1/booking/times");
    expect(c?.url.searchParams.get("date")).toBe("2026-12-01");
    expect(c?.url.searchParams.get("party_size")).toBe("4");
    expect(c?.url.searchParams.get("lang")).toBe("en");
    expect(c?.init.next?.tags).toEqual(["laudro:booking", "laudro:hours"]);
  });

  it("retries a read on 503 and 429, honouring Retry-After", async () => {
    sleeps.length = 0;
    const m = mockFetch(
      problem(503),
      () => new Response("{}", { status: 429, headers: { "retry-after": "2" } }),
      json({ name: "A" }),
    );
    await expect(client(m.fetch).site()).resolves.toEqual({ name: "A" });
    expect(m.calls).toHaveLength(3);
    expect(sleeps[1]).toBe(2000);
  });

  it("does not wait for a Retry-After longer than the cap: fails at once", async () => {
    sleeps.length = 0;
    const m = mockFetch(
      () => new Response("{}", { status: 429, headers: { "retry-after": "40" } }),
      json({ name: "A" }),
    );
    const err = await client(m.fetch)
      .site()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RbApiError);
    expect((err as RbApiError).status).toBe(429);
    expect((err as RbApiError).retryAfter).toBe(40);
    expect(m.calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("still retries a Retry-After of exactly the cap", async () => {
    sleeps.length = 0;
    const m = mockFetch(
      () => new Response("{}", { status: 429, headers: { "retry-after": "5" } }),
      json({ name: "A" }),
    );
    await expect(client(m.fetch).site()).resolves.toEqual({ name: "A" });
    expect(sleeps).toEqual([5000]);
  });

  it("submitForm returns a long-Retry-After 429 at once", async () => {
    sleeps.length = 0;
    const m = mockFetch(
      () => new Response("{}", { status: 429, headers: { "retry-after": "30" } }),
    );
    const res = await submitForm("/api/booking", BOOKING, { fetch: m.fetch, retry });
    expect(res.ok).toBe(false);
    expect(m.calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("gives up after the retry budget", async () => {
    const m = mockFetch(problem(500));
    await expect(client(m.fetch).site()).rejects.toBeInstanceOf(RbApiError);
    expect(m.calls).toHaveLength(3);
  });

  it("retries a read on a network error", async () => {
    const m = mockFetch(new TypeError("fetch failed"), json({ ok: 1 }));
    await expect(client(m.fetch).booking()).resolves.toEqual({ ok: 1 });
  });

  it("retries a form write on 5xx and network errors with one Idempotency-Key", async () => {
    const created = { id: "00000000-0000-4000-8000-000000000001", status: "new" };
    const a = mockFetch(
      problem(503),
      new TypeError("fetch failed"),
      problem(429),
      json(created, 201),
    );
    const rb = createClient({
      apiUrl: "https://api.test/v1/",
      secret: "rbs_test",
      fetch: a.fetch,
      retry: { ...retry, retries: 3 },
    });
    await expect(rb.bookingRequests.create(BOOKING)).resolves.toEqual(created);
    expect(a.calls).toHaveLength(4);
    const keys = a.calls.map((c) => new Headers(c.init.headers).get("idempotency-key"));
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });

  it("retries a form write on 409 with Retry-After, same key, honouring the delay", async () => {
    const created = { id: "00000000-0000-4000-8000-000000000001", status: "new" };
    sleeps.length = 0;
    const a = mockFetch(
      json({ title: "Conflict" }, 409, { "retry-after": "1" }),
      json(created, 200),
    );
    await expect(client(a.fetch).bookingRequests.create(BOOKING)).resolves.toEqual(created);
    expect(a.calls).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
    const keys = a.calls.map((c) => new Headers(c.init.headers).get("idempotency-key"));
    expect(new Set(keys).size).toBe(1);
  });

  it("does not retry a form write on 409 without Retry-After", async () => {
    const a = mockFetch(problem(409), json({}));
    await expect(client(a.fetch).bookingRequests.create(BOOKING)).rejects.toThrow();
    expect(a.calls).toHaveLength(1);
  });

  it("does not retry 409 on reads", async () => {
    const a = mockFetch(json({}, 409, { "retry-after": "1" }), json({}));
    await expect(client(a.fetch).booking()).rejects.toThrow();
    expect(a.calls).toHaveLength(1);
  });

  it("track retries 429 only", async () => {
    const a = mockFetch(problem(500), json({}));
    await client(a.fetch).track({ name: "page_view", path: "/" });
    expect(a.calls).toHaveLength(1);
    expect(new Headers(a.calls[0]?.init.headers).get("idempotency-key")).toBeNull();
  });

  it("parses Retry-After as seconds or a date", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter("Wed, 01 Jan 2031 00:00:10 GMT", Date.UTC(2031, 0, 1))).toBe(10_000);
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });
});

describe("writes", () => {
  it("checks the body with zod before sending, and forwards the visitor IP", async () => {
    const m = mockFetch(json({ id: "00000000-0000-4000-8000-000000000001", status: "new" }));
    const rb = client(m.fetch);
    expect(() => rb.bookingRequests.create({ ...BOOKING, party_size: 0 })).toThrow();
    expect(m.calls).toHaveLength(0);
    await rb.contact.create(
      { name: "A", email: "guest@example.com", message: "Hi", t: "1.x" },
      { ip: "203.0.113.7" },
    );
    const c = m.calls[0];
    expect(c?.url.pathname).toBe("/v1/contact");
    expect(c?.init.method).toBe("POST");
    expect(new Headers(c?.init.headers).get("x-forwarded-for")).toBe("203.0.113.7");
    expect(JSON.parse(String(c?.init.body))).toMatchObject({ name: "A" });
  });

  it("sends an Idempotency-Key, the caller's when given, a fresh one per call otherwise", async () => {
    const m = mockFetch(json({ id: "00000000-0000-4000-8000-000000000001", status: "new" }));
    const rb = client(m.fetch);
    const msg = { name: "A", email: "guest@example.com", message: "Hi", t: "1.x" };
    await rb.contact.create(msg);
    await rb.contact.create(msg);
    await rb.contact.create(msg, { idempotencyKey: "my-key" });
    const key = (i: number) => new Headers(m.calls[i]?.init.headers).get("idempotency-key");
    expect(key(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(key(1)).not.toBe(key(0));
    expect(key(2)).toBe("my-key");
  });

  it("track never throws", async () => {
    const m = mockFetch(problem(500));
    await expect(client(m.fetch).track({ name: "page_view", path: "/" })).resolves.toBeUndefined();
    await expect(
      client(m.fetch).track({ name: "nope" as "page_view", path: "/" }),
    ).resolves.toBeUndefined();
  });
});

describe("signFormToken", () => {
  it("matches the backend v2 format <unix>.<hex hmac of laudro-form2:unix, keyed by sha256 hex of the secret>", async () => {
    const now = new Date("2026-11-16T10:00:00Z");
    const unix = Math.floor(now.getTime() / 1000);
    const key = createHash("sha256").update("rbs_test", "utf8").digest("hex");
    const expected = createHmac("sha256", key).update(`laudro-form2:${unix}`).digest("hex");
    await expect(signFormToken("rbs_test", now)).resolves.toBe(`${unix}.${expected}`);
  });
});

describe("openNow", () => {
  const day = (date: string, opens_at: string, closes_at: string) => ({
    date,
    weekday: 1,
    holiday: null,
    open: {
      closed: false,
      special: false,
      note: null,
      intervals: [{ opens: "09:00", closes: "02:00", opens_at, closes_at }],
    },
    kitchen: null,
    booking: null,
    lunch: null,
  });
  const hours = {
    days: [
      day("2026-11-15", "2026-11-15T09:00:00+02:00", "2026-11-16T02:00:00+02:00"),
      day("2026-11-16", "2026-11-16T09:00:00+02:00", "2026-11-17T02:00:00+02:00"),
    ],
  };

  it("is open after midnight inside yesterday's overnight interval", () => {
    expect(openNow(hours, new Date("2026-11-16T01:30:00+02:00"))).toEqual({
      open: true,
      closes_at: "2026-11-16T02:00:00+02:00",
      next_opens_at: null,
    });
  });

  it("is closed between intervals and names the next opening", () => {
    expect(openNow(hours, new Date("2026-11-16T05:00:00+02:00"))).toEqual({
      open: false,
      closes_at: null,
      next_opens_at: "2026-11-16T09:00:00+02:00",
    });
  });

  it("is closed when the kind has no hours", () => {
    expect(openNow(hours, new Date("2026-11-16T12:00:00+02:00"), "kitchen").open).toBe(false);
  });
});

describe("forms entry", () => {
  it("submitForm returns data on success", async () => {
    const created = { id: "00000000-0000-4000-8000-000000000001", status: "new" };
    const m = mockFetch(json(created));
    await expect(submitForm("/api/booking", BOOKING, { fetch: m.fetch })).resolves.toEqual({
      ok: true,
      data: created,
    });
    expect(new Headers(m.calls[0]?.init.headers).get("authorization")).toBeNull();
  });

  it("submitForm returns field errors and does not retry 5xx", async () => {
    const m = mockFetch(
      problem(422, { errors: [{ path: "phone", code: "invalid", message: "Bad phone" }] }),
    );
    const res = await submitForm("/api/booking", BOOKING, { fetch: m.fetch, retry });
    expect(res).toMatchObject({ ok: false, status: 422, fieldErrors: { phone: "Bad phone" } });
    const n = mockFetch(problem(502));
    expect((await submitForm("/api/booking", {}, { fetch: n.fetch, retry })).ok).toBe(false);
    expect(n.calls).toHaveLength(1);
  });

  it("submitForm resolves a network error as status 0", async () => {
    const m = mockFetch(new TypeError("offline"));
    await expect(submitForm("/api/x", {}, { fetch: m.fetch })).resolves.toMatchObject({
      ok: false,
      status: 0,
    });
    expect(fieldErrors(null)).toEqual({});
  });

  it("forms.ts does not import server-only", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../src/forms.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/server-only/);
    expect(src).not.toMatch(/from "\.\/client"/);
  });
});

describe("LaudroApiError message", () => {
  const p = (extra: object) => ({
    type: "about:blank",
    title: "Bad request",
    status: 400,
    ...extra,
  });
  it("appends field errors", () => {
    const e = new RbApiError(
      400,
      p({ errors: [{ path: "week", code: "x", message: "Use YYYY-Www" }] }),
    );
    expect(e.message).toBe("Bad request: week: Use YYYY-Www");
  });
  it("appends detail and field errors", () => {
    const e = new RbApiError(
      400,
      p({
        detail: "Invalid query",
        errors: [
          { path: "week", code: "x", message: "Use YYYY-Www" },
          { path: "a", code: "x", message: "Bad" },
        ],
      }),
    );
    expect(e.message).toBe("Bad request: Invalid query: week: Use YYYY-Www; a: Bad");
  });
  it("skips detail equal to title", () => {
    expect(new RbApiError(400, p({ detail: "Bad request" })).message).toBe("Bad request");
  });
  it("uses the title alone, or the fallback without a problem", () => {
    expect(new RbApiError(400, p({})).message).toBe("Bad request");
    expect(new RbApiError(502, null).message).toBe("Restaurant API error 502");
  });
});

describe("guest bookings", () => {
  const VIEW = {
    restaurant_name: "Example",
    location_id: "00000000-0000-4000-8000-000000000002",
    location_name: "Main",
    restaurant_phone: null,
    date: "2030-06-08",
    time: "19:00:00",
    party_size: 2,
    name: "Test Guest",
    note: null,
    lang: "en",
    status: "new",
    change_request: null,
    can_cancel: true,
    can_change: true,
    change_until: "2030-06-08T14:00:00.000Z",
  };

  it("reads a booking by token, encoded, and never caches it", async () => {
    const m = mockFetch(json(VIEW));
    const rb = createClient({
      apiUrl: "https://api.test/v1/",
      secret: "rbs_test",
      fetch: m.fetch,
      retry,
      readInit: (ctx) => ({ next: { revalidate: ctx.revalidate } }) as RequestInit,
    });
    await expect(rb.guestBooking("a/b c")).resolves.toEqual(VIEW);
    const c = m.calls[0];
    expect(c?.url.pathname).toBe("/v1/guest/bookings/a%2Fb%20c");
    expect(c?.init.method).toBe("GET");
    expect(c?.init.next).toEqual({ revalidate: 0 });
  });

  it("cancels with a POST and no body, forwarding the visitor IP", async () => {
    const m = mockFetch(json({ ...VIEW, status: "cancelled" }));
    const res = await client(m.fetch).cancelGuestBooking("tok", { ip: "203.0.113.7" });
    expect(res.status).toBe("cancelled");
    const c = m.calls[0];
    expect(c?.url.pathname).toBe("/v1/guest/bookings/tok/cancel");
    expect(c?.init.method).toBe("POST");
    expect(c?.init.body).toBeUndefined();
    expect(new Headers(c?.init.headers).get("x-forwarded-for")).toBe("203.0.113.7");
    expect(new Headers(c?.init.headers).get("idempotency-key")).toBeNull();
  });

  it("checks a change with zod before sending, then posts it", async () => {
    const m = mockFetch(json(VIEW));
    const rb = client(m.fetch);
    expect(() =>
      rb.changeGuestBooking("tok", { date: "2030-06-08", time: "19:00", party_size: 0 }),
    ).toThrow();
    expect(m.calls).toHaveLength(0);
    await rb.changeGuestBooking("tok", { date: "2030-06-08", time: "20:00", party_size: 4 });
    const c = m.calls[0];
    expect(c?.url.pathname).toBe("/v1/guest/bookings/tok/change");
    expect(JSON.parse(String(c?.init.body))).toEqual({
      date: "2030-06-08",
      time: "20:00",
      party_size: 4,
    });
  });

  it("asks fetch for no-store on the read, with or without readInit", async () => {
    const m = mockFetch(json(VIEW));
    await client(m.fetch).guestBooking("tok");
    expect(m.calls[0]?.init.cache).toBe("no-store");
  });

  it("does not retry a change that the API answers with a long Retry-After", async () => {
    const long = new Response(
      JSON.stringify({ type: "x", title: "Too many requests", status: 429 }),
      {
        status: 429,
        headers: { "content-type": "application/problem+json", "retry-after": "3600" },
      },
    );
    const a = mockFetch(long, json(VIEW));
    await expect(
      client(a.fetch).changeGuestBooking("tok", {
        date: "2030-06-08",
        time: "20:00",
        party_size: 4,
      }),
    ).rejects.toMatchObject({ status: 429, retryAfter: 3600 });
    expect(a.calls).toHaveLength(1);
  });

  it("throws the problem of a 404 and does not retry a 409", async () => {
    const a = mockFetch(problem(404));
    await expect(client(a.fetch).guestBooking("nope")).rejects.toMatchObject({ status: 404 });
    const b = mockFetch(problem(409));
    await expect(client(b.fetch).cancelGuestBooking("tok")).rejects.toMatchObject({ status: 409 });
    expect(b.calls).toHaveLength(1);
  });
});

describe("instant reservations", () => {
  const LOC = "00000000-0000-4000-8000-0000000000aa";
  const RES = {
    date: "2026-12-01",
    time: "19:00",
    party_size: 2,
    name: "Test Guest",
    email: "guest@example.com",
    lang: "en" as const,
    hp: "",
    t: "1700000000.abc",
  };
  const CREATED = {
    id: "00000000-0000-4000-8000-000000000001",
    status: "confirmed",
    reference: "AB12",
  };
  const coded = (status: number, code: string, extra: object = {}) =>
    problem(status, { code, ...extra });
  const keyOf = (c?: Call) => new Headers(c?.init.headers).get("idempotency-key");

  it("availability sends the query and is never cached", async () => {
    const m = mockFetch(json({ times: [] }));
    await client(m.fetch).reservations.availability({
      date: "2026-12-01",
      party_size: 4,
      area: "terrace",
      location_id: LOC,
    });
    const c = m.calls[0];
    expect(c?.url.pathname).toBe("/v1/reservations/availability");
    expect(c?.url.searchParams.get("date")).toBe("2026-12-01");
    expect(c?.url.searchParams.get("party_size")).toBe("4");
    expect(c?.url.searchParams.get("area")).toBe("terrace");
    expect(c?.url.searchParams.get("location_id")).toBe(LOC);
    expect(c?.init.cache).toBe("no-store");
  });

  it("availability leaves out unset options", async () => {
    const m = mockFetch(json({ times: [] }));
    await client(m.fetch).reservations.availability({ date: "2026-12-01", party_size: 2 });
    expect(m.calls[0]?.url.search).toBe("?date=2026-12-01&party_size=2");
  });

  it("create posts the body with the caller's key and returns the booking", async () => {
    const m = mockFetch(json(CREATED, 201));
    const out = await client(m.fetch).reservations.create(RES, {
      idempotencyKey: "key-1",
      ip: "203.0.113.7",
    });
    expect(out).toEqual(CREATED);
    const c = m.calls[0];
    expect(c?.url.pathname).toBe("/v1/reservations");
    expect(c?.init.method).toBe("POST");
    expect(keyOf(c)).toBe("key-1");
    expect(new Headers(c?.init.headers).get("x-forwarded-for")).toBe("203.0.113.7");
    expect(JSON.parse(String(c?.init.body))).toMatchObject({ time: "19:00", email: RES.email });
  });

  it("create checks the body first and needs a key", async () => {
    const m = mockFetch(json(CREATED, 201));
    const rb = client(m.fetch);
    expect(() =>
      rb.reservations.create({ ...RES, party_size: 0 }, { idempotencyKey: "k" }),
    ).toThrow();
    expect(() => rb.reservations.create(RES, { idempotencyKey: "" })).toThrow();
    expect(m.calls).toHaveLength(0);
  });

  it("create reuses the key on a 5xx retry and on a network retry", async () => {
    const a = mockFetch(coded(502, "x"), json(CREATED, 201));
    await client(a.fetch).reservations.create(RES, { idempotencyKey: "k-5xx" });
    expect(a.calls.map(keyOf)).toEqual(["k-5xx", "k-5xx"]);
    const b = mockFetch(new TypeError("fetch failed"), json(CREATED, 201));
    await client(b.fetch).reservations.create(RES, { idempotencyKey: "k-net" });
    expect(b.calls.map(keyOf)).toEqual(["k-net", "k-net"]);
  });

  it("maps slot_taken with its alternatives", async () => {
    const alternatives = [{ time: "19:30", start: "2026-12-01T17:30:00.000Z" }];
    const m = mockFetch(coded(409, "slot_taken", { alternatives }));
    const err = await client(m.fetch)
      .reservations.create(RES, { idempotencyKey: "k" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LaudroReservationError);
    expect(err).toBeInstanceOf(RbApiError);
    expect(err).toMatchObject({ status: 409, code: "slot_taken", alternatives });
  });

  it.each([
    [409, "idempotency_mismatch"],
    [503, "instant_unavailable"],
    [422, "too_large"],
  ])("maps %i %s", async (status, code) => {
    const m = mockFetch(coded(status, code));
    const err = await client(m.fetch)
      .reservations.create(RES, { idempotencyKey: "k" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LaudroReservationError);
    expect(err).toMatchObject({ status, code, alternatives: [] });
  });

  it("keeps other errors as LaudroApiError, with field errors", async () => {
    const m = mockFetch(
      problem(422, { errors: [{ path: "phone", code: "invalid_phone", message: "Bad phone" }] }),
    );
    const err = await client(m.fetch)
      .reservations.create(RES, { idempotencyKey: "k" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RbApiError);
    expect(err).not.toBeInstanceOf(LaudroReservationError);
    expect((err as RbApiError).fieldErrors).toEqual({ phone: "Bad phone" });
  });

  it("an unknown outcome after retries says: replay with the same key", async () => {
    const net = mockFetch(new TypeError("fetch failed"));
    const e1 = await client(net.fetch)
      .reservations.create(RES, { idempotencyKey: "k-unknown" })
      .catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(LaudroReservationOutcomeUnknownError);
    expect(e1).toMatchObject({ idempotencyKey: "k-unknown" });
    expect(net.calls).toHaveLength(3);
    const five = mockFetch(coded(500, "x"));
    const e2 = await client(five.fetch)
      .reservations.create(RES, { idempotencyKey: "k-500" })
      .catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(LaudroReservationOutcomeUnknownError);
    expect(e2).toMatchObject({ idempotencyKey: "k-500", status: 500 });
  });

  it("a replay with the same key and body returns the same booking", async () => {
    const m = mockFetch(json(CREATED, 201));
    const rb = client(m.fetch);
    const a = await rb.reservations.create(RES, { idempotencyKey: "same" });
    const b = await rb.reservations.create(RES, { idempotencyKey: "same" });
    expect(b).toEqual(a);
    expect(m.calls.map(keyOf)).toEqual(["same", "same"]);
  });

  it("keeps strict /v1 request-only usage: no reservation call, no extra header", async () => {
    const m = mockFetch(json({ id: "00000000-0000-4000-8000-000000000001", status: "new" }));
    await client(m.fetch).bookingRequests.create(BOOKING);
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0]?.url.pathname).toBe("/v1/booking-requests");
  });
});
