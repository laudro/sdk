# AGENTS.md

`@laudrohq/sdk`: the typed client for the Laudro `/v1` API. Restaurant websites use it on the server to read content and send guest forms. It is published to npm from this repo.

## Layout

- `src/core.ts`: the framework-free client (`createClient`). Any runtime.
- `src/next.ts`: the Next.js entry. Adds cache tags and revalidate. Imports `server-only`.
- `src/forms.ts`: browser-safe. Form schemas and `submitForm`. It never sees the secret.
- `src/index.ts`: re-exports `next`.
- `src/client.ts`, `retry.ts`, `open-now.ts`, `form-token.ts`, `webhook.ts`: the parts.
- `test/`: vitest, one file per part.

The API schemas and types come from `@laudrohq/contracts` (a dev dependency from npm). The build bundles them into `dist`, so a site installs one package. Do not make it a runtime dependency.

## Rules

- The site secret stays on the server. `core` and `forms` never import `server-only`; `forms` never takes the secret.
- A booking request is a request, not a booking. Never name or type it as confirmed.
- Do not change the webhook signature scheme (`laudro-signature: t=<unix>,v1=<hex>`). The Laudro backend signs with it.
- Keep the public names. A rename keeps the old name as a deprecated alias.
- zod v4 for every schema. TypeScript strict with `noUncheckedIndexedAccess`. ESM only.
- Write the test first.
- A change a user can see needs a changeset: `pnpm changeset`.

## Check your work

```sh
pnpm install
pnpm verify   # lint, format, typecheck, test, build, tarball check
```

All of it must pass before a pull request is ready.
