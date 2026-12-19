# @laudrohq/sdk

Typed client for the Laudro `/v1` API, the backend for restaurant websites. One method per endpoint: `site`, `locations`, `hours`, `menus`, `lunch`, `page`, `packages`, `booking`, `checkPreview`, `reservations.availability`, `reservations.create`, `bookingRequests.create`, `eventRequests.create`, `contact.create` and `track`.

It runs on your server and keeps the site secret out of the browser. It also exports the zod schemas and types of the API (`@laudrohq/contracts`), `openNow`, `signFormToken`, `verifyWebhook` and `expandCacheTags`.

## Install

```sh
pnpm add @laudrohq/sdk
```

The package is public on npmjs.com. No token is needed.

## Entries

| Import                | Use                                                                        |
| --------------------- | -------------------------------------------------------------------------- |
| `@laudrohq/sdk/next`  | Next.js: adds cache tags and revalidate to reads. Imports `server-only`.   |
| `@laudrohq/sdk/core`  | Any runtime (Node script, CLI, MCP server). No framework code.             |
| `@laudrohq/sdk/forms` | Browser-safe: the form schemas and `submitForm`. It never sees the secret. |

## Example

```ts
import { createClient, openNow } from "@laudrohq/sdk/next";

const laudro = createClient({
  apiUrl: process.env.LAUDRO_API_URL!, // https://api.laudro.app/v1
  secret: process.env.LAUDRO_SITE_SECRET!, // REPLACE_ME
});

const site = await laudro.site({ lang: "en" });
const { menus } = await laudro.menus({ lang: "en" });
const hours = await laudro.hours({ from: "2026-01-01", to: "2026-01-14" });
const status = openNow(hours.locations[0]!); // { open, closes_at, next_opens_at }
```

Errors throw `LaudroApiError` with `status`, `problem` and `fieldErrors`. The client type is `LaudroClient`. The old `RbApiError` and `RbClient` names still work but are deprecated.

Form and write calls take `onResponse(headers)`, called with the headers of a good response (server side only). Site-kit reads the demo `laudro-debug` header there.

## Form token

Guest forms carry a form token `t`. Sign it on your server when the form renders with `signFormToken(secret)` and put it in a hidden field. From 0.12.0 the SDK signs version 2 of the token: `<unix>.<hex HMAC-SHA256(key = sha256 hex of the site secret, "laudro-form2:<unix>")>`. A form that was opened before a site secret rotation then still arrives during the 24-hour overlap. Version 2 needs an API that answers `form_expired` (any production API since 2026-12-18).

When the token is too old, too new or signed with a key the site no longer has, the API answers `409` with problem type `.../problems/form_expired` and stores nothing. Get a fresh token and send the form once more; if that also fails, ask the guest to reload the page. `@laudrohq/site-kit` does this for you.

## Instant reservations

For a location whose `site().reservations` says `instant: true`, a guest can book a table that is confirmed at once. Check `availability`, then `create` with a stable idempotency key (one per guest attempt, kept across replays):

```ts
const { times } = await laudro.reservations.availability({
  date: "2026-12-01",
  party_size: 2,
  location_id, // optional
  area, // optional
}); // never cached; advice only

try {
  const booking = await laudro.reservations.create(body, { idempotencyKey, ip });
  // { id, status: "confirmed", reference }
} catch (err) {
  if (err instanceof LaudroReservationError) {
    // err.code: "slot_taken" (offer err.alternatives), "idempotency_mismatch",
    //           "instant_unavailable", "too_large"
  } else if (err instanceof LaudroReservationOutcomeUnknownError) {
    // Network failure or 5xx after retries: the booking may exist.
    // Call create again with the same key and body. Do not tell the guest yet.
  }
}
```

The SDK sends the key as `Idempotency-Key` and reuses it on its own retries. Replaying the same key and body returns the same booking, so it is never booked twice. The same key with another body is `idempotency_mismatch`. On `instant_unavailable` and `too_large`, fall back to `bookingRequests.create` (a request, not a booking) or show the phone number. A site that only uses booking requests needs no change.

## Rules

- Never send the site secret to the browser. A form posts to your own route, and that route calls the SDK.
- A booking request is not a booking. `bookingRequests.create` answers `status: "new"`; never show it as confirmed.
- Show only the allergens the API returns.

## More

- Docs: https://developers.laudro.app/docs/sdk
- Agent skill and references: https://developers.laudro.app/docs/skill.md, or `laudro init` writes it into a new site.
- Site logic and route handlers: `@laudrohq/site-kit`.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](https://github.com/laudro/.github/blob/main/CONTRIBUTING.md). Run `pnpm verify` before you open a pull request, and add a changeset (`pnpm changeset`) for a change users can see.

## License

MIT. See [LICENSE](LICENSE).
