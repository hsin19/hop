import { bindings, defineConfig } from "cf/config";

export default defineConfig({
    worker: {
        name: "hop",
        entrypoint: "src/index.ts",
        // No nodejs_compat: Hono and nanoid are pure Web Standard APIs. Adding the
        // compat layer only costs bundle size and cold-start time here.
        compatibilityDate: "2026-08-01",
        domains: ["hop.hsin19.com"],
        env: {
            HOP_KV: bindings.kv({ id: "4f6834e55ce84a79ab03c563e4d77f1b" }),

            // Browsers may only POST ciphertext from these origins. Not a security
            // boundary (curl ignores CORS) — the real limits are the WAF rate-limit rule
            // and MAX_PAYLOAD_CHARS. show-me-way's dev server is 8045, its preview 8046.
            ALLOWED_ORIGINS: bindings.text(
                "https://trip.hsin19.com,http://localhost:8045,http://localhost:8046",
            ),

            // Bearer token for /api/v1/links and DELETE. The value lives on the Worker, never
            // in this file; a deploy keeps it, and fails if it was never set.
            ADMIN_SECRET: bindings.secret(),

            // TURNSTILE_SECRET is left out on purpose: declaring a secret makes it required,
            // and this one is optional (when absent the Turnstile check is skipped). A deploy
            // keeps secrets it does not know about, so setting it on the Worker is enough.
        },
        observability: {
            enabled: true,
            // Also exported over OTLP to Grafana Cloud. The destinations are account-level
            // (Cloudflare dashboard > Observability > Destinations) and hold the Grafana
            // token; deploy does not check they exist, so a missing one just means no
            // export. persist keeps Cloudflare's own copy for the dashboard.
            logs: { enabled: true, destinations: ["grafana-logs"], persist: true },
            traces: { enabled: true, destinations: ["grafana-traces"], persist: true },
        },
    },
});
