# hop

Short links and end-to-end encrypted blob relay, on Cloudflare Workers + KV.
Runs at `hop.hsin19.com`.

Two things share one store, at deliberately different trust levels:

- **blobs** — anonymous ciphertext drops from a browser. hop never sees plaintext
  and **never redirects to them**.
- **links** — ordinary short links. Only creatable with `ADMIN_SECRET`, and the only
  kind `GET /:code` will redirect to.

## Why the split

Redirect capability is what an abuser wants: an open redirect on `hsin19.com` is a
free phishing hop and can get the apex domain flagged by Safe Browsing, taking every
other service on it down with it. Storing an opaque encrypted blob is not worth
stealing. So the write endpoint decides the kind and records it — a client-supplied
field would let an anonymous writer promote its blob into a redirect.

`tests/index.test.ts` pins this: a blob whose plaintext is `https://phishing.example/`
must come back as JSON, never as a 302.

## Encryption is the caller's job

hop stores whatever string it is handed. The end-to-end encryption lives in the
client (show-me-way): plaintext is compressed, encrypted with AES-GCM-128, and only
the ciphertext is uploaded. **The key never reaches hop** — it travels in the URL
fragment of the share link, which browsers do not send in requests. A log line
holding both an id and its key would be a plaintext payload, so nothing here should
ever accept, log, or store a key.

Updating a blob keeps that property: the client re-encrypts with the **same key**
already printed in the QR code and a **fresh IV**, then `PUT`s the new ciphertext
with the `editToken` it received on creation. hop verifies the token and swaps the
payload; the key never comes along.

## API

| Method   | Path                  | Auth                  | Notes                                                                                                                                                                                                                 |
| -------- | --------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/health`             | —                     | `{ status, service, time }`                                                                                                                                                                                           |
| `POST`   | `/api/v1/blobs`       | Turnstile (optional)  | Body is the payload as `text/plain`. 64,000 char cap, default TTL 90 days, `?ttl=<seconds>` to override. Returns `{ id, editToken, expiresAt, ttl }`                                                                  |
| `GET`    | `/api/v1/blobs/:id`   | —                     | The record, minus `ownerToken`                                                                                                                                                                                        |
| `PUT`    | `/api/v1/blobs/:id`   | `Bearer editToken`    | Re-upload under the same id: body is the new payload as `text/plain`, same 64,000 char cap, TTL restarts from now (`?ttl=` as for POST). Returns `{ id, createdAt, updatedAt, expiresAt, ttl }`. A `link` id is `404` |
| `DELETE` | `/api/v1/blobs/:id`   | `Bearer editToken`    | Revoke a blob. A `link` id is `404`                                                                                                                                                                                   |
| `POST`   | `/api/v1/links`       | `Bearer ADMIN_SECRET` | `{ url, ttl?, meta? }`. `url` must be `http(s)`                                                                                                                                                                       |
| `DELETE` | `/api/v1/entries/:id` | `Bearer ADMIN_SECRET` | Revoke an entry                                                                                                                                                                                                       |
| `GET`    | `/:code`              | —                     | `302` for a link; the JSON record for a blob                                                                                                                                                                          |

Uploads are `text/plain` on purpose: it keeps them CORS-simple, so a browser skips
the preflight `OPTIONS` — one fewer mobile round trip on the request sitting between
a user tapping "share" and seeing a link.

TTLs are clamped to 60s–365d. `createdAt` and `expiresAt` are both epoch
**milliseconds**.

```bash
# store ciphertext
curl -X POST https://hop.hsin19.com/api/v1/blobs \
  -H 'Content-Type: text/plain' --data-binary 'BASE64URL_CIPHERTEXT'

# create a short link
curl -X POST https://hop.hsin19.com/api/v1/links \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/somewhere/long"}'
```

## Development

```bash
pnpm install
pnpm dev             # Vite dev server running the Worker, on http://localhost:8787
pnpm run fix         # repairs what the checks can repair
pnpm run check:slim  # after every change: the checks, all at the same time; changes no file
pnpm run check       # before a pull request: everything CI runs (the same, as there are no end-to-end tests)
```

## Setup

One-time, per environment:

1. `pnpm exec cf kv namespaces create --title HOP_KV`, then put the id into
   `cloudflare.config.ts`.
2. `ADMIN_SECRET` — the bearer token guarding `POST /api/v1/links` and
   `DELETE /api/v1/entries/:id`. Generate one (`openssl rand -base64 32`) and set it
   on the Worker, which is the only place it lives:
   `pnpm exec cf workers secrets update ADMIN_SECRET --worker hop --type secret_text`.
   A deploy keeps it, and fails while it is missing. Before the Worker exists there is
   nothing to set it on, so the very first deploy takes it from a file instead:
   `pnpm run deploy --secrets-file <path>`.
3. Bind the custom domain: Workers → Settings → Domains & Routes → `hop.hsin19.com`.
4. Add a WAF rate-limiting rule — this, not Turnstile, is the first line of defence
   for the anonymous write path:
   - Expression: `starts_with(http.request.uri.path, "/api/v1/blobs") and http.request.method in {"POST" "PUT" "DELETE"}`
     — the owner endpoints are in it too, so guessing an `editToken` is bounded by
     the same budget as spamming uploads.
   - Limit: 10 requests per minute per IP
5. Repo settings → Secrets and variables:
   - **Actions**: `secrets.CLOUDFLARE_API_TOKEN`, `secrets.CODECOV_TOKEN`, and
     `vars.CLOUDFLARE_ACCOUNT_ID` (an account id is not a secret, matching the
     other repos here).
   - **Dependabot**: `AUTOMERGE_TOKEN`, made as
     [hsin19/actions](https://github.com/hsin19/actions#token) says. What merges on its own is in
     [`.github/workflows/README.md`](.github/workflows/README.md).

`TURNSTILE_SECRET` is deliberately unset. `verifyTurnstile` waves requests through
when it is absent, so turning the challenge on is `pnpm exec cf workers secrets update
TURNSTILE_SECRET --worker hop --type secret_text` and nothing else. Unlike
`ADMIN_SECRET` it is not declared in `cloudflare.config.ts`, because a declared secret
is required; a deploy keeps undeclared ones, so the value survives. Leave it off until
abuse justifies putting a challenge in front of a share button.

## Conventions

pnpm, plus [Vite+](https://viteplus.dev) for formatting (Oxfmt), linting and type checking (Oxlint),
tests (Vitest) and the pre-commit hook, all configured in `vite.config.ts`.

The formatting and the lint rules in `vite.shared.ts` are the same in all my TypeScript repositories.
The original is in [hsin19/repolint](https://github.com/hsin19/repolint), which compares the copy
here, and also lints the workflows and documents. `pnpm run lint:repo` runs it, which takes
[uv](https://docs.astral.sh/uv/).

Upgrade Vite+ with `pnpm dlx --package=vite-plus@latest vp migrate --no-interactive`: it moves
the `vite` and `vitest` versions in `pnpm-workspace.yaml` along with it.
