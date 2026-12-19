# @laudrohq/sdk

## 0.12.0

### Minor Changes

- 8a41eb3: `signFormToken` now signs version 2 of the form token, keyed by the hash of the site secret, so a form opened before a site secret rotation still arrives during the 24-hour overlap. It needs an API that answers `form_expired` (409) for an expired or unknown form token; on that answer, get a fresh token and send the form once more.

## 0.11.0

### Minor Changes

- Add instant reservations: `reservations.availability` (never cached) and `reservations.create` with a caller-supplied idempotency key. Errors are `LaudroReservationError` (`code`, `alternatives`) and `LaudroReservationOutcomeUnknownError` (replay with the same key and body). `LaudroApiError` now keeps the raw response `body`. Needs `@laudrohq/contracts` 0.5.

## 0.10.3

### Patch Changes

- First release from the laudro/sdk repo. No code change.

## 0.10.2

### Patch Changes

- Build against @laudrohq/contracts; no API change.

## 0.10.1

### Patch Changes

- `EventRequestCreate`: an event request needs a phone or an email (at least one), like a booking. The message is optional.

## 0.10.0

### Minor Changes

- Guest booking manage link. The sdk gets `guestBooking`, `cancelGuestBooking` and `changeGuestBooking`, which take the token from the link in the guest message. Booking results carry the new lifecycle fields. The site-kit gets `loadGuestBooking` for the manage page and `createGuestBookingHandler` for its cancel and change form.

## 0.9.0

### Minor Changes

- Any site language.

  - site-kit: breaking. `SITE_LANGS` and `DEFAULT_SITE_LANG` are removed. A site takes its languages from `GET /v1/site` (`default_lang`, `languages`): the default language is at `/`, every other language under `/<code>/`. New `messages(lang, overrides)` reads the hand-checked language packs (`en`, `et`); a site's own `src/messages/<lang>.json` changes single words, and a language with no pack falls back to English. Allergen names come from the pack. `sitemap.xml` and `hreflang` list every language, with `x-default` on the default language.
  - sdk: `Lang` is now any BCP 47 code (`en`, `et`, `fi`, `pt-BR`), not `"et" | "en"`. The site object has `default_lang` and `languages`. A read without `lang` answers in the restaurant's default language.

## 0.8.1

### Patch Changes

- The phone field descriptions say that the API checks the number (libphonenumber, default region EE) and answers 422 `invalid_phone`. The SDK README and docs comments name the real API host https://api.laudro.app/v1.

## 0.8.0

### Minor Changes

- 1c63521: A page read now also carries the `laudro:pages` tag. A webhook with `rb:pages` refreshes every page. Before, only the tag of one page worked.

### Patch Changes

- 27109f7: `booking.times` and the `/api/booking-times` handler take `lang`, so the special-day note comes in the page language.
- 41fb172: A 429 with a `Retry-After` longer than 5 s is returned at once instead of retried. `LaudroApiError` has `retryAfter` (seconds), and `createFormHandler` passes `Retry-After` on and logs a `[laudro] rate limited` line.
- c950318: A form post without the form token `t` now says where to get one: "Form token missing. Get one from /api/form-token and wait a few seconds before you send."

## 0.7.0

### Minor Changes

- 2fea24c: `LaudroApiError.message` now includes the problem detail and each field error, for example `Bad request: week: Use YYYY-Www`.

## 0.6.0

### Minor Changes

- 9480dc0: - SDK: `booking.times({ date, location_id?, party_size? })` returns the start times the booking request accepts on a day.
  - site-kit: `createBookingTimesHandler` for a site route, closed days in `bookingDays`, `bookingSummary`, `formatShortDate`, `createRepeatGuard` and a lazy form token (`warmToken`).
  - site-kit: a client-side check failure now has the type `<api>/problems/validation`, and the field codes `closed`, `outside_hours`, `past`, `too_far`, `too_soon`, `out_of_range` and `invalid_date` get et and en texts. `focusFirst` focuses a radio group.
  - site-kit: `packagePriceLabel` returns the price without a leading dash. JSON-LD `@id` and the canonical URL use the site root, so both languages name one restaurant.
  - SDK: `hours()` responses carry `lang_fallback`. With `lang: "en"`, a special day's note is the English text when there is one.

## 0.5.0

### Minor Changes

- c2e29be: - New Laudro names for the site-kit exports; the old Rb names stay as deprecated aliases.
  - The SDK client takes an `onResponse` option, and the site kit uses it and `LaudroApiError`.
  - New message keys `invalidEmail` and `sendAnotherMessage` for the forms.
  - Closed-day notes show on the opening hours.
  - Demo sites show a warning when the demo content is dropped.

## 0.4.0

### Minor Changes

- 5a68c3a: Lunch items have `sold_out`.

## 0.3.0

### Minor Changes

- b8da766: Renamed to Laudro. New names: webhook header `laudro-signature` (verifyWebhook reads it first and falls back to `rb-signature`), cache tags `laudro:*` (was `rb:*`), site secret prefix `lds_live_`. For one release the SDK still signs form tokens over the legacy `rb-form:<unix>` and sends the legacy `rb-preview-token` header, so sites keep working if the API rolls back to a pre-rename image (the new API accepts both). It switches to `laudro-form:` and `laudro-preview-token` in a later release. New `expandCacheTags(tags)`: maps each `rb:x` or `laudro:x` tag to both families, deduped. The `content.updated` payload still names tags as `rb:*`, so a custom webhook route must call `expandCacheTags(payload.tags)` and revalidate every result.

## 0.2.0

### Minor Changes

- 0b65fae: The SDK runs outside Next.js. New entries: `@laudrohq/sdk/core` (no framework code, for Node scripts, CLIs and MCP servers; `createClient` takes an optional `readInit` hook) and `@laudrohq/sdk/next` (Next.js cache tags and revalidate, server-only). The root entry still points at `/next`. Form writes (`bookingRequests`, `eventRequests`, `contact`) now send an `Idempotency-Key` header automatically (or your `idempotencyKey`) and retry on network errors, 5xx and 429. Site-kit imports `/next`.

## 0.1.0

### Minor Changes

- 23f8113: Menu items gain optional `tagline` and `ingredients` texts. Deploy the API before using this SDK version, because the SDK parses responses strictly.
