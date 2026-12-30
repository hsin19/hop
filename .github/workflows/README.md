# CI/CD Workflows

## Architecture

```
check.yml   workflow_call → check: format · lint + typecheck · unit tests
                                   · build (dry-run) → Codecov upload
pr.yml      pull_request  → check.yml · dependency-review
                          → auto-merge (Dependabot)
deploy.yml  push to main  → check.yml → deploy to Cloudflare Workers → smoke check
```

`check.yml` is a reusable (`workflow_call`) workflow holding the single definition
of "did this tree pass" — everything `pnpm run check` covers locally. Both other
workflows call it, so a PR and a `main` push are held to the same bar.

`check` runs each check as its own step rather than chaining them into one
command, so the failing step names itself in the Actions UI, and the steps are
conditioned to keep going after one fails so a single run reports every failure
instead of stopping at the first. (They do stop depending on a successful
`pnpm install`, which would otherwise red all of them at once and bury the real
cause.) The `Build` step is `cf deploy --dry-run`: it bundles and validates
`cloudflare.config.ts` without touching the account, so it is a check, not a deploy.

Neither caller is called `ci.yml`, and that is the point: CI is not what tells them
apart — both run the same gate — so they are named for the event that starts them.
`pr.yml` therefore does not run on `main` pushes at all; `deploy.yml` handles that
commit, gate included. `check.yml` also takes a `workflow_dispatch`, so "run every
check against this ref" is available without going through either.

`deploy.yml` has no separate build job. `pnpm run build` is the same dry-run
`check.yml` already performed on this exact tree, and `cf deploy` builds from
source itself, so there is no artifact to hand between the two. The cost of this
layout is that every `main` push — a Dependabot auto-merge included — runs the full
suite again; that double run per merged PR is the price of holding a direct push to
`main` to the same bar as a PR.

The deploy never carries a secret value: `ADMIN_SECRET` lives on the Worker, and
since `cloudflare.config.ts` declares it, a deploy fails while it is missing.
Afterwards the `/health` endpoint is probed with retries, which is what
`tests/index.test.ts`'s "reports the service name" test exists to keep assertable.

## Dependency review

`pr.yml`'s `dependency-review` job fails every PR with "Dependency review is not
supported on this repository" until the **Dependency graph** is on — enable
Dependabot alerts (Settings → Advanced Security), which switches it on too. It
also gates `auto-merge`, so with the graph off no Dependabot PR ever merges.

## Dependabot auto-merge → deploy

`pr.yml`'s `auto-merge` job hands a Dependabot PR to the shared
[`dependabot-automerge.yml`](https://github.com/hsin19/actions#dependabot-auto-merge) once `check` and
`dependency-review` are green. That README says what it merges, what it leaves alone, and how to make
its `AUTOMERGE_TOKEN`. The push of the merge to `main` triggers `deploy.yml`.

A red Dependabot PR (typically peer-dependency skew —
`@cloudflare/vitest-plugin` only runs the `vitest` majors its peer range
names) is left for a human; there is no auto-repair job.

The `vite-plus-manual` and `vite-plus-security-manual` groups in `dependabot.yml` are
not auto-merged — the shared workflow skips every group whose name ends in `-manual`.
Where Dependabot moved `vite-plus` without the `vite` it comes with, `check` fails, and
`pnpm run lint:repo --fix` and then `pnpm install` on the PR repair it.

## Coverage → Codecov

The `test:ci` step writes two reports — `coverage/lcov.info` and
`test-report.junit.xml` (test results) — and both are uploaded through
`codecov/codecov-action@v7`. Thresholds and the PR comment policy live in
`codecov.yml`; the measured scope — `src/**/*.ts` — is set in `vite.config.ts`.

Both uploads live in `check.yml`, so every caller gets them: a PR uploads its own
reports through `pr.yml`, and the `main` baseline those are diffed against is the
upload from `deploy.yml`'s call — the only run of the suite on the default branch.

> `CODECOV_TOKEN` is an **Actions** secret (Settings → Secrets and variables →
> Actions) — unlike `AUTOMERGE_TOKEN`. A Dependabot PR therefore cannot read it, so
> the upload no-ops there; `fail_ci_if_error: false` on both steps is what keeps
> that from failing an otherwise green bump.

Both upload steps carry `if: ${{ !cancelled() }}` so a failing `Build` step still
ships the reports the tests already produced — on `main` in particular, dropping
them would leave the next PR diffed against a stale baseline.
