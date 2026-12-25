import { cloudflare } from "@cloudflare/vite-plugin";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig, lazyPlugins } from "vite-plus";
import { fmt, lint } from "./vite.shared.ts";

export default defineConfig({
    // Lazy, so `vp fmt` and `vp lint` read this file without starting the Workers plugin.
    plugins: lazyPlugins(() => [
        // Not under Vitest: next to cloudflareTest, coverage reads 0%.
        !process.env.VITEST && cloudflare(),
        cloudflareTest({
            config: true,
            // Deterministic secrets so tests assert real auth behaviour instead of
            // the tautology where an absent ADMIN_SECRET makes every token match.
            // TURNSTILE_SECRET stays unset: that is the shipped default, and the
            // tests that need it enabled override it per-request.
            miniflare: {
                bindings: {
                    ADMIN_SECRET: "test-admin-secret",
                },
            },
        }),
    ]),
    // The Worker's source maps, uploaded on deploy. Unset, the plugin only emits them while observability is enabled.
    environments: {
        ssr: { build: { sourcemap: true } },
    },
    // The port a local show-me-way points VITE_HOP_BASE_URL at.
    server: {
        port: 8787,
        strictPort: true,
    },
    test: {
        include: ["tests/**/*.test.ts"],
        coverage: {
            // workerd lacks the node inspector Session API that v8 coverage needs.
            provider: "istanbul",
            reporter: ["text", "text-summary", "html", "lcov"],
            include: ["src/**/*.ts"],
            // Not a quality bar, Codecov compares that with main. Every test can pass while
            // nothing is instrumented; below 1% means coverage broke, not that tests are missing.
            thresholds: { lines: 1 },
        },
    },
    fmt,
    lint: { ...lint, ignorePatterns: ["dist", ".cloudflare", "coverage"] },
    staged: {
        "*": "vp check --fix",
    },
});
