import { env as workerEnv } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import app from "../src/index";
import type { PlatformBindings } from "../src/types";

const ADMIN = "Bearer test-admin-secret";

// The annotation is a check: src/types.ts lists the bindings by hand, and this line stops
// compiling when cloudflare.config.ts no longer declares one of them.
const env: PlatformBindings = workerEnv;

function postBlob(payload: string, init: RequestInit = {}) {
    return app.request(
        "/api/v1/blobs",
        {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: payload,
            ...init,
        },
        env,
    );
}

function putBlob(id: string, payload: string, auth: string | null, query = "") {
    return app.request(
        `/api/v1/blobs/${id}${query}`,
        {
            method: "PUT",
            headers: {
                "Content-Type": "text/plain",
                ...(auth ? { Authorization: auth } : {}),
            },
            body: payload,
        },
        env,
    );
}

function deleteBlob(id: string, auth: string | null) {
    return app.request(
        `/api/v1/blobs/${id}`,
        {
            method: "DELETE",
            headers: auth ? { Authorization: auth } : {},
        },
        env,
    );
}

async function createBlob(payload: string) {
    const body = await (
        await postBlob(payload)
    ).json<{ id: string; editToken: string; expiresAt: number }>();
    return { ...body, auth: `Bearer ${body.editToken}` };
}

function postLink(body: unknown, auth: string | null = ADMIN) {
    return app.request(
        "/api/v1/links",
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(auth ? { Authorization: auth } : {}),
            },
            body: JSON.stringify(body),
        },
        env,
    );
}

describe("health", () => {
    it("reports the service name so the deploy smoke check can assert on it", async () => {
        const res = await app.request("/health", {}, env);
        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toMatchObject({ status: "ok", service: "hop" });
    });
});

describe("POST /api/v1/blobs", () => {
    it("stores a payload and returns an 8-char id with an edit token", async () => {
        const res = await postBlob("ciphertext-abc");
        expect(res.status).toBe(201);

        const body = await res.json<{ id: string; editToken: string; ttl: number }>();
        expect(body.id).toMatch(/^[A-Za-z0-9]{8}$/);
        expect(body.editToken).toMatch(/^[A-Za-z0-9]{32}$/);
        expect(body.ttl).toBe(90 * 86400);
    });

    it("round-trips the payload through GET", async () => {
        const { id } = await (await postBlob("ciphertext-round-trip")).json<{ id: string }>();

        const res = await app.request(`/api/v1/blobs/${id}`, {}, env);
        expect(res.status).toBe(200);
        await expect(res.json()).resolves.toMatchObject({
            payload: "ciphertext-round-trip",
            kind: "blob",
        });
    });

    it("never leaks ownerToken through a read — it is the bearer secret for updates", async () => {
        const { id } = await (await postBlob("secret-bearing")).json<{ id: string }>();

        const viaApi = await (
            await app.request(`/api/v1/blobs/${id}`, {}, env)
        ).json<Record<string, unknown>>();
        const viaCode = await (
            await app.request(`/${id}`, {}, env)
        ).json<Record<string, unknown>>();

        expect(viaApi).not.toHaveProperty("ownerToken");
        expect(viaCode).not.toHaveProperty("ownerToken");
    });

    it("keeps createdAt and expiresAt in the same unit", async () => {
        const { id } = await (await postBlob("unit-check")).json<{ id: string }>();
        const record = await (
            await app.request(`/api/v1/blobs/${id}`, {}, env)
        ).json<{ createdAt: number; expiresAt: number }>();

        // Both are epoch milliseconds, so the gap is the TTL in ms. A seconds/ms mix
        // would put expiresAt in 1970 and this difference wildly off.
        expect(record.expiresAt - record.createdAt).toBe(90 * 86400 * 1000);
    });

    it("rejects an empty payload", async () => {
        expect((await postBlob("")).status).toBe(400);
    });

    it("rejects a payload over the size cap", async () => {
        expect((await postBlob("x".repeat(64_001))).status).toBe(413);
    });

    it("accepts a payload of exactly the documented 64,000 characters", async () => {
        expect((await postBlob("x".repeat(64_000))).status).toBe(201);
    });

    it.each([
        ["1", 60],
        [String(400 * 86400), 365 * 86400],
    ])("clamps ?ttl=%s into the documented 60s–365d", async (requested, ttl) => {
        const res = await app.request(
            `/api/v1/blobs?ttl=${requested}`,
            {
                method: "POST",
                headers: { "Content-Type": "text/plain" },
                body: "clamped-ttl",
            },
            env,
        );

        await expect(res.json()).resolves.toMatchObject({ ttl });
    });
});

describe("Turnstile, once TURNSTILE_SECRET is set", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const post = (siteverify: () => Promise<Response>, token = "token") => {
        const fetch = vi.fn(siteverify);
        vi.stubGlobal("fetch", fetch);
        const res = app.request(
            "/api/v1/blobs",
            { method: "POST", headers: { "CF-Turnstile-Token": token }, body: "ciphertext" },
            { ...env, TURNSTILE_SECRET: "test-turnstile-secret" },
        );
        return { fetch, res };
    };
    const answers = (body: string, status = 200) => Promise.resolve(new Response(body, { status }));

    it("stores the blob when siteverify confirms the token", async () => {
        expect((await post(() => answers('{"success":true}')).res).status).toBe(201);
    });

    it("rejects a missing token without asking siteverify", async () => {
        const { fetch, res } = post(() => answers('{"success":true}'), "");
        expect((await res).status).toBe(403);
        expect(fetch).not.toHaveBeenCalled();
    });

    // Fail closed: anything but an explicit yes is a no.
    it.each<[string, () => Promise<Response>]>([
        ["cannot be reached", () => Promise.reject(new TypeError("fetch failed"))],
        ["answers with an HTML error page", () => answers("<html>", 502)],
        ["answers 200 with an empty body", () => answers("")],
        ["answers 200 with null", () => answers("null")],
        ["answers 200 without a verdict", () => answers("{}")],
        ["answers 200 with a non-boolean verdict", () => answers('{"success":"true"}')],
        ["rejects the token", () => answers('{"success":false}')],
    ])("rejects the upload when siteverify %s", async (_label, siteverify) => {
        expect((await post(siteverify).res).status).toBe(403);
    });
});

describe("open redirect", () => {
    // The reason the blob/link split exists. Anyone may write a blob, so if a blob
    // whose plaintext looks like a URL could redirect, hop would be a free phishing
    // hop on hsin19.com and could get the whole domain flagged.
    it("does NOT redirect for a blob whose payload is a URL", async () => {
        const { id } = await (
            await postBlob("https://phishing.example/login")
        ).json<{ id: string }>();

        const res = await app.request(`/${id}`, {}, env);
        expect(res.status).toBe(200);
        expect(res.headers.get("location")).toBeNull();
        await expect(res.json()).resolves.toMatchObject({ kind: "blob" });
    });
});

describe("POST /api/v1/links", () => {
    it("rejects an unauthenticated caller", async () => {
        expect((await postLink({ url: "https://example.com" }, null)).status).toBe(401);
    });

    it("rejects a wrong bearer token", async () => {
        expect((await postLink({ url: "https://example.com" }, "Bearer nope")).status).toBe(401);
    });

    it("rejects a payload that is not an http(s) URL", async () => {
        expect((await postLink({ url: "javascript:alert(1)" })).status).toBe(400);
        expect((await postLink({ url: "not a url" })).status).toBe(400);
        expect((await postLink({})).status).toBe(400);
    });

    it("redirects for a link created through the admin endpoint", async () => {
        const { id } = await (
            await postLink({ url: "https://example.com/target" })
        ).json<{ id: string }>();

        const res = await app.request(`/${id}`, {}, env);
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe("https://example.com/target");
    });
});

describe("DELETE /api/v1/entries/:id", () => {
    it("requires admin auth", async () => {
        const { id } = await (await postBlob("delete-me")).json<{ id: string }>();
        const res = await app.request(`/api/v1/entries/${id}`, { method: "DELETE" }, env);
        expect(res.status).toBe(401);
    });

    it("makes the entry unreadable afterwards", async () => {
        const { id } = await (await postBlob("delete-me")).json<{ id: string }>();

        const del = await app.request(
            `/api/v1/entries/${id}`,
            {
                method: "DELETE",
                headers: { Authorization: ADMIN },
            },
            env,
        );
        expect(del.status).toBe(204);

        expect((await app.request(`/api/v1/blobs/${id}`, {}, env)).status).toBe(404);
        expect((await app.request(`/${id}`, {}, env)).status).toBe(404);
    });
});

describe("misses", () => {
    it("404s an unknown id on both read paths", async () => {
        expect((await app.request("/api/v1/blobs/doesnotexist", {}, env)).status).toBe(404);
        expect((await app.request("/nosuchid1", {}, env)).status).toBe(404);
    });

    it("404s an over-long id instead of hitting KV", async () => {
        const get = vi.fn(() => Promise.resolve(null));
        const spied = { ...env, HOP_KV: { ...env.HOP_KV, get } };

        expect((await app.request(`/${"a".repeat(200)}`, {}, spied)).status).toBe(404);
        expect(get).not.toHaveBeenCalled();
    });

    // One route answering 404 while the other serves the broken value, or crashes on it,
    // is the disagreement readRecord exists to prevent.
    it.each(["not json", "null", "123", '"text"', "{}", "[]", '{"kind":"link"}'])(
        "404s a corrupted record on both read paths: %s",
        async (stored) => {
            await env.HOP_KV.put("entry:corrupt", stored, { expirationTtl: 60 });

            expect((await app.request("/api/v1/blobs/corrupt", {}, env)).status).toBe(404);
            expect((await app.request("/corrupt", {}, env)).status).toBe(404);
        },
    );
});

describe("PUT /api/v1/blobs/:id", () => {
    it("replaces the payload under the same id and stamps updatedAt, leaving createdAt alone", async () => {
        const { id, auth } = await createBlob("v1");
        const before = await (
            await app.request(`/api/v1/blobs/${id}`, {}, env)
        ).json<{ createdAt: number }>();

        const res = await putBlob(id, "v2", auth);
        expect(res.status).toBe(200);
        const body = await res.json<{
            id: string;
            createdAt: number;
            updatedAt: number;
            ttl: number;
        }>();
        expect(body.id).toBe(id);
        expect(body.createdAt).toBe(before.createdAt);
        expect(body.updatedAt).toBeGreaterThanOrEqual(before.createdAt);
        expect(body.ttl).toBe(90 * 86400);

        const after = await (
            await app.request(`/api/v1/blobs/${id}`, {}, env)
        ).json<Record<string, unknown>>();
        expect(after).toMatchObject({
            payload: "v2",
            kind: "blob",
            createdAt: before.createdAt,
            updatedAt: body.updatedAt,
        });
    });

    it("never leaks ownerToken through the update response or the read after it", async () => {
        const { id, auth } = await createBlob("v1");
        const res = await putBlob(id, "v2", auth);
        expect(await res.json()).not.toHaveProperty("ownerToken");
        expect(await (await app.request(`/api/v1/blobs/${id}`, {}, env)).json()).not.toHaveProperty(
            "ownerToken",
        );
    });

    it("keeps the same editToken valid across updates", async () => {
        const { id, auth } = await createBlob("v1");
        expect((await putBlob(id, "v2", auth)).status).toBe(200);
        expect((await putBlob(id, "v3", auth)).status).toBe(200);
        await expect(
            (await app.request(`/api/v1/blobs/${id}`, {}, env)).json(),
        ).resolves.toMatchObject({ payload: "v3" });
    });

    it("rejects a wrong or missing editToken without touching the payload", async () => {
        const { id, auth } = await createBlob("v1");
        expect((await putBlob(id, "v2", "Bearer nope")).status).toBe(401);
        expect((await putBlob(id, "v2", null)).status).toBe(401);
        // The admin secret is not an owner token either.
        expect((await putBlob(id, "v2", ADMIN)).status).toBe(401);
        await expect(
            (await app.request(`/api/v1/blobs/${id}`, {}, env)).json(),
        ).resolves.toMatchObject({ payload: "v1" });
        expect((await putBlob(id, "v2", auth)).status).toBe(200);
    });

    it("404s an unknown id", async () => {
        expect((await putBlob("doesnotexist", "x", "Bearer whatever")).status).toBe(404);
    });

    // A link is admin-only redirect capability; the anonymous owner path must not be
    // able to reach one, or even confirm that one lives at that id.
    it("404s a link, and the link still redirects afterwards", async () => {
        const { id } = await (
            await postLink({ url: "https://example.com/keep" })
        ).json<{ id: string }>();

        expect((await putBlob(id, "https://phishing.example/", ADMIN)).status).toBe(404);
        expect((await putBlob(id, "https://phishing.example/", "Bearer whatever")).status).toBe(
            404,
        );

        const res = await app.request(`/${id}`, {}, env);
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe("https://example.com/keep");
    });

    it("rejects an empty or oversized payload after auth", async () => {
        const { id, auth } = await createBlob("v1");
        expect((await putBlob(id, "", auth)).status).toBe(400);
        expect((await putBlob(id, "x".repeat(64_001), auth)).status).toBe(413);
        await expect(
            (await app.request(`/api/v1/blobs/${id}`, {}, env)).json(),
        ).resolves.toMatchObject({ payload: "v1" });
    });

    it("restarts the TTL from now and clamps a caller-supplied ttl", async () => {
        const { id, auth } = await createBlob("v1");
        const short = await (await putBlob(id, "v2", auth, "?ttl=1")).json<{ ttl: number }>();
        expect(short.ttl).toBe(60);

        const long = await (
            await putBlob(id, "v3", auth, `?ttl=${365 * 86400}`)
        ).json<{ updatedAt: number; expiresAt: number }>();
        expect(long.expiresAt - long.updatedAt).toBe(365 * 86400 * 1000);
    });
});

describe("DELETE /api/v1/blobs/:id", () => {
    it("rejects a wrong or missing editToken", async () => {
        const { id } = await createBlob("keep");
        expect((await deleteBlob(id, "Bearer nope")).status).toBe(401);
        expect((await deleteBlob(id, null)).status).toBe(401);
        expect((await app.request(`/api/v1/blobs/${id}`, {}, env)).status).toBe(200);
    });

    it("makes the blob unreadable on both read paths", async () => {
        const { id, auth } = await createBlob("revoke-me");
        expect((await deleteBlob(id, auth)).status).toBe(204);
        expect((await app.request(`/api/v1/blobs/${id}`, {}, env)).status).toBe(404);
        expect((await app.request(`/${id}`, {}, env)).status).toBe(404);
    });

    it("404s a link, and the link still redirects afterwards", async () => {
        const { id } = await (
            await postLink({ url: "https://example.com/keep" })
        ).json<{ id: string }>();
        expect((await deleteBlob(id, ADMIN)).status).toBe(404);
        expect((await app.request(`/${id}`, {}, env)).status).toBe(302);
    });
});

describe("CORS", () => {
    it("does not allow an origin outside ALLOWED_ORIGINS", async () => {
        const res = await app.request(
            "/health",
            { headers: { Origin: "https://evil.example" } },
            env,
        );
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("preflights PUT and DELETE with an Authorization header for an allowed origin", async () => {
        const res = await app.request(
            "/api/v1/blobs/abc12345",
            {
                method: "OPTIONS",
                headers: {
                    Origin: "http://localhost:8045",
                    "Access-Control-Request-Method": "PUT",
                    "Access-Control-Request-Headers": "authorization,content-type",
                },
            },
            env,
        );

        expect(res.status).toBe(204);
        expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:8045");
        const methods = res.headers.get("access-control-allow-methods") ?? "";
        expect(methods).toContain("PUT");
        expect(methods).toContain("DELETE");
        expect(res.headers.get("access-control-allow-headers") ?? "").toMatch(/authorization/i);
    });
});
