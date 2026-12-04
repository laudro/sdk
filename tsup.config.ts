import { defineConfig } from "tsup";

// ESM only. @laudrohq/contracts (from npm) is bundled into the SDK, code and types, so a site
// installs one package. zod and server-only stay external (runtime deps).
// `core` and `forms` never import server-only; only `next` (and `index`, which re-exports it) do.
export default defineConfig({
  entry: ["src/index.ts", "src/core.ts", "src/next.ts", "src/forms.ts"],
  format: ["esm"],
  // `paths` points the types build at the contracts types: through the package name the dts
  // bundler treats it as external and leaves `export * from` in dist/*.d.ts.
  dts: {
    resolve: ["@laudrohq/contracts"],
    compilerOptions: {
      baseUrl: ".",
      paths: { "@laudrohq/contracts": ["./node_modules/@laudrohq/contracts/dist/index.d.ts"] },
    },
  },
  noExternal: ["@laudrohq/contracts"],
  external: ["server-only", "zod"],
  clean: true,
  sourcemap: false,
  target: "es2023",
  platform: "neutral",
});
