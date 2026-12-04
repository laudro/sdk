# @laudrohq/sdk

Typed client for the Laudro `/v1` API, the backend for restaurant websites. One method per endpoint: `site`, `locations`, `hours`, `menus`, `lunch`, `page`, `packages`, `booking`, `checkPreview`, `bookingRequests.create`, `eventRequests.create`, `contact.create` and `track`.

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
