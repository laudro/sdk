import "server-only";

import { createClient as createCoreClient, type LaudroClientOptions } from "./client";

export * from "./core";

/** Core client plus (the core already applies DEFAULT_REVALIDATE_SECONDS) Next.js fetch cache tags and revalidate on cacheable reads. */
export function createClient(options: LaudroClientOptions) {
  return createCoreClient({
    readInit: ({ tags, revalidate }) =>
      ({
        next: { tags, revalidate },
      }) as Partial<RequestInit>,
    ...options,
  });
}
