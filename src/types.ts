import type { KvBinding } from "./lib/store";

/**
 * `blob` is anonymous, browser-written ciphertext and is NEVER redirected to.
 * `link` is a redirect target and can only be created with ADMIN_SECRET.
 *
 * The split is the whole security model: redirect capability is what an abuser
 * wants, so it lives behind the one endpoint a stranger cannot reach. The kind is
 * therefore decided by the endpoint and written into the record — a client-supplied
 * field (`meta.type` and friends) would let an anonymous writer promote itself.
 */
export type EntryKind = "blob" | "link";

/**
 * What handlers can read off `c.env`. HOP_KV is left out, so that they take the
 * EntryStore from the context and never the raw platform binding.
 *
 * Declared by hand rather than taken from the generated `Env`: that only has what
 * cloudflare.config.ts declares, which leaves out TURNSTILE_SECRET, and its
 * optionality is load-bearing (see verifyTurnstile).
 */
export type Bindings = {
    ALLOWED_ORIGINS: string;
    ADMIN_SECRET: string;
    /** Absent by default — Turnstile stays off until abuse justifies its UX cost. */
    TURNSTILE_SECRET?: string;
};

/** Everything the Worker is deployed with, for the one middleware that builds the store. */
export type PlatformBindings = Bindings & { HOP_KV: KvBinding };

export type EntryRecord = {
    id: string;
    kind: EntryKind;
    /** blob: base64url(iv ‖ ciphertext). link: an http(s) URL. */
    payload: string;
    /**
     * Bearer secret for `PUT` / `DELETE /api/v1/blobs/:id`, handed to the creator
     * once as `editToken` and never returned by any read. Optional only because
     * records written before it existed have none — those can never be updated.
     */
    ownerToken?: string;
    /** epoch milliseconds; present only once the blob has been re-uploaded via PUT. */
    updatedAt?: number;
    meta: Record<string, unknown>;
    /** epoch milliseconds — same unit as expiresAt, deliberately. */
    createdAt: number;
    expiresAt: number;
};
